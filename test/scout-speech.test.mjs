import test from "node:test";
import assert from "node:assert/strict";

import {
  createScoutSpeech,
  INSTRUCTIONS,
  MAX_TEXT,
  MODEL,
  VOICE
} from "../src/scout-speech.mjs";

const MESSAGE = "Tell me which parts of the job you have done. Then I will ask one question. That last sentence must survive.";
const CONFIG = () => ({ baseUrl: "https://api.example.test/v1/", apiKey: "test-key" });

function wav(bytes = 64) {
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24000, 24);
  buffer.writeUInt32LE(48000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(bytes, 40);
  return buffer;
}

function fakeFetch(handler) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  fetcher.calls = calls;
  return fetcher;
}

function good(body = wav()) {
  return new Response(body, { status: 200, headers: { "content-type": "audio/wav" } });
}

test("one provider call carries the text as WAV settings with delivery instructions", async () => {
  const audio = wav(128);
  const fetcher = fakeFetch(() => good(audio));
  const speak = createScoutSpeech({ fetch: fetcher, config: CONFIG });

  const out = await speak(`  ${MESSAGE}  `);

  assert.deepEqual(out, audio);
  assert.equal(fetcher.calls.length, 1);
  const { url, init } = fetcher.calls[0];
  assert.equal(url, "https://api.example.test/v1/audio/speech");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["content-type"], "application/json");
  assert.equal(init.headers.authorization, "Bearer test-key");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body), {
    model: MODEL,
    voice: VOICE,
    response_format: "wav",
    input: MESSAGE,
    instructions: INSTRUCTIONS
  });
  assert.equal(MODEL, "gpt-4o-mini-tts");
  assert.equal(VOICE, "coral");
});

test("the instructions ask for natural speech, no effects, and the text's own language", () => {
  assert.match(INSTRUCTIONS, /conversational/i);
  assert.match(INSTRUCTIONS, /language it is written in/i);
  assert.match(INSTRUCTIONS, /do not sound cheerful/i);
  assert.match(INSTRUCTIONS, /do not make breathing/i);
});

test("input is bounded and unconfigured providers never get a request", async () => {
  const fetcher = fakeFetch(() => good());
  const speak = createScoutSpeech({ fetch: fetcher, config: CONFIG });

  for (const bad of ["", "   ", null, undefined, 42, "x".repeat(MAX_TEXT + 1)]) {
    await assert.rejects(speak(bad), (err) => err.status === 400);
  }
  assert.equal(fetcher.calls.length, 0);

  for (const config of [
    () => ({ baseUrl: "https://api.example.test/v1", apiKey: "" }),
    () => ({ baseUrl: "", apiKey: "test-key" }),
    () => ({})
  ]) {
    await assert.rejects(
      createScoutSpeech({ fetch: fetcher, config })("Hello."),
      (err) => err.status === 503
    );
  }
  assert.equal(fetcher.calls.length, 0);
});

test("provider errors map to retryable statuses without echoing text or keys", async () => {
  const cases = [
    [500, 503, 30],
    [429, 429, 30],
    [400, 400, 0]
  ];
  for (const [status, expected, retryAfter] of cases) {
    const fetcher = fakeFetch(() => new Response("upstream secret detail", { status }));
    const speak = createScoutSpeech({ fetch: fetcher, config: CONFIG });
    await assert.rejects(speak(MESSAGE), (err) => {
      assert.equal(err.status, expected);
      assert.equal(err.retryAfter, retryAfter);
      assert.ok(!err.message.includes("test-key"));
      assert.ok(!err.message.includes(MESSAGE));
      assert.ok(!err.message.includes("upstream"));
      return true;
    });
  }
});

test("a network failure is a 503, not a crash", async () => {
  const speak = createScoutSpeech({
    fetch: async () => { throw new Error("socket exploded with test-key"); },
    config: CONFIG
  });
  await assert.rejects(speak("Hello."), (err) =>
    err.status === 503 && !err.message.includes("test-key"));
});

test("a body that is not RIFF/WAVE is refused", async () => {
  for (const body of ["not audio at all", wav().subarray(0, 20)]) {
    const speak = createScoutSpeech({
      fetch: fakeFetch(() => new Response(body, { status: 200 })),
      config: CONFIG
    });
    await assert.rejects(speak("Hello."), (err) => err.status === 503 && err.retryAfter === 30);
  }
});

test("a large audio body is refused", async () => {
  const speak = createScoutSpeech({
    fetch: fakeFetch(() => good(Buffer.alloc(256))),
    config: CONFIG,
    maxAudioBytes: 128
  });
  await assert.rejects(speak("Hello."), (err) => err.status === 503);
});

test("the timeout covers the body read, aborts it, and the next call recovers", async () => {
  let calls = 0;
  const speak = createScoutSpeech({
    timeoutMs: 50,
    config: CONFIG,
    fetch: async (url, init) => {
      calls += 1;
      if (calls === 1) {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(8));
            init.signal.addEventListener("abort", () => {
              controller.error(new DOMException("The operation was aborted.", "AbortError"));
            });
          }
        });
        return new Response(stream, { status: 200 });
      }
      return good();
    }
  });

  const started = Date.now();
  await assert.rejects(speak("Hello."), (err) => err.status === 504 && err.retryAfter === 5);
  assert.ok(Date.now() - started < 2000);

  assert.equal((await speak("Hello again.")).toString("ascii", 0, 4), "RIFF");
  assert.equal(calls, 2);
});

test("one synthesis at a time and an hourly ceiling", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const fetcher = fakeFetch(async () => {
    calls += 1;
    await gate;
    return good();
  });
  const speak = createScoutSpeech({ fetch: fetcher, config: CONFIG, limit: 2 });

  const first = speak("First message.");
  await assert.rejects(
    speak("Second message."),
    (err) => err.status === 429 && /already speaking/i.test(err.message) && err.retryAfter === 5
  );
  release();
  await first;
  assert.equal(calls, 1);

  await speak("Third message.");
  await assert.rejects(
    speak("Fourth message."),
    (err) => err.status === 429 && err.retryAfter === 600
  );
  assert.equal(calls, 2);
});
