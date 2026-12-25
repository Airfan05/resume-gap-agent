import { getConfig } from "./config.mjs";

export const MODEL = "gpt-4o-mini-tts";
export const VOICE = "coral";
export const MAX_TEXT = 2000;
export const MAX_AUDIO = 16 * 1024 * 1024;

// Read by the voice model as delivery direction, never by Scout as content.
export const INSTRUCTIONS = [
  "You are a calm, attentive colleague talking with one person in a quiet room, not a narrator or an announcer.",
  "Speak the text exactly as written, in the language it is written in, and never translate, add, or leave out words.",
  "Keep the delivery natural and conversational: relaxed pace, ordinary emphasis, small variation in pitch, and short pauses at commas and sentence endings.",
  "Stay warm and understated. Do not sound cheerful, salesy, theatrical, or overly enthusiastic, and do not stretch vowels.",
  "Do not make breathing, sighing, laughing, humming, or any other sound that is not part of the text.",
  "Keep the volume even from the first word to the last."
].join(" ");

export class SpeechError extends Error {
  constructor(message, status = 503, retryAfter = 30) {
    super(message);
    this.name = "SpeechError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function setting(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function timeoutOr(err, message) {
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return new SpeechError(message, 504, 5);
  }
  return err;
}

function tooLarge() {
  return new SpeechError("Scout's voice returned too much audio. Try a shorter reply.", 503, 30);
}

async function readAudio(res, limit) {
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  if (!res.body || typeof res.body.getReader !== "function") {
    const whole = Buffer.from(await res.arrayBuffer());
    if (whole.length > limit) throw tooLarge();
    return whole;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(Buffer.from(value));
    }
  } catch (err) {
    try { await reader.cancel(); } catch {}
    throw err;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks);
}

// A little-endian RIFF/WAVE container is the only format this endpoint promises.
function isWav(buffer) {
  return Buffer.isBuffer(buffer) &&
    buffer.length >= 44 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE";
}

export function createScoutSpeech(options = {}) {
  const config = options.config || getConfig;
  const send = options.fetch || globalThis.fetch;
  const timeoutMs = setting(options.timeoutMs ?? process.env.RGA_SPEECH_TIMEOUT_MS, 20_000);
  const limit = setting(options.limit ?? process.env.RGA_SPEECH_HOURLY_LIMIT, 120);
  const maxAudio = setting(options.maxAudioBytes, MAX_AUDIO);
  let window = { start: 0, count: 0 };
  let busy = false;

  return async function speak(text) {
    const message = typeof text === "string" ? text.trim() : "";
    if (!message || message.length > MAX_TEXT) {
      throw new SpeechError("Send a message of up to 2,000 characters.", 400, 0);
    }
    if (busy) throw new SpeechError("Scout is already speaking. Try again in a moment.", 429, 5);
    const now = Date.now();
    if (now - window.start > 3_600_000) window = { start: now, count: 0 };
    if (window.count >= limit) {
      throw new SpeechError("The hourly voice limit is reached. Try again later.", 429, 600);
    }
    window.count += 1;
    busy = true;
    try {
      const cfg = config() || {};
      const baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
      const apiKey = String(cfg.apiKey || "");
      if (!baseUrl || !apiKey) {
        throw new SpeechError("Scout's voice is unavailable right now. Try again.", 503, 60);
      }

      // The signal covers the request and the whole body read.
      const signal = AbortSignal.timeout(timeoutMs);
      let res;
      try {
        res = await send(`${baseUrl}/audio/speech`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: MODEL,
            voice: VOICE,
            response_format: "wav",
            input: message,
            instructions: INSTRUCTIONS
          }),
          signal
        });
      } catch (err) {
        throw timeoutOr(err, "Scout's voice took too long. Try again.");
      }

      if (!res.ok) {
        try { await res.body?.cancel?.(); } catch {}
        if (res.status === 429) {
          throw new SpeechError("Scout's voice is busy. Try again in a moment.", 429, 30);
        }
        if (res.status === 400 || res.status === 413 || res.status === 422) {
          throw new SpeechError("Scout could not voice that reply.", 400, 0);
        }
        throw new SpeechError("Scout's voice is unavailable right now. Try again.", 503, 30);
      }

      let audio;
      try {
        audio = await readAudio(res, maxAudio);
      } catch (err) {
        throw timeoutOr(err, "Scout's voice took too long. Try again.");
      }
      if (!isWav(audio)) {
        throw new SpeechError("Scout's voice returned unusable audio. Try again.", 503, 30);
      }
      return audio;
    } catch (err) {
      if (err instanceof SpeechError) throw err;
      throw new SpeechError("Scout's voice is unavailable right now. Try again.", 503, 30);
    } finally {
      busy = false;
    }
  };
}
