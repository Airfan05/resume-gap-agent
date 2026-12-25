// Hands-free Scout: speak first, take one utterance, wait for the reply to be spoken, then listen again.
// Every callback is host owned; the only network call is the same-origin neural voice endpoint.

const TEXT = {
  unsupported: "Voice isn't available here. Type your message instead.",
  denied: "Microphone access is blocked. Allow the mic in your browser, or type your message.",
  noMic: "No microphone was found. Type your message instead.",
  network: "Voice input needs a connection right now. Type your message instead.",
  playback: "Scout couldn’t play audio. Try starting voice again, or type a reply.",
  failed: "Voice input stopped. Type your message instead.",
  silence: "I didn't catch that. Tap the mic and try again, or type it instead."
};

const SPEECH_PATH = "/api/scout/speech";
const SPEECH_TIMEOUT = 15000;

export function createScoutVoice({ onTranscript, onState, onError, endpoint, timeout, language } = {}) {
  const said = typeof onTranscript === "function" ? onTranscript : () => {};
  const announce = typeof onState === "function" ? onState : () => {};
  const fail = typeof onError === "function" ? onError : () => {};

  const synth = globalThis.speechSynthesis || null;
  const Recognizer = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
  const Utterance = globalThis.SpeechSynthesisUtterance || null;

  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext || null;
  const AudioClass = globalThis.Audio || null;
  const speechPath = typeof endpoint === "string" && endpoint ? endpoint : SPEECH_PATH;
  const waitMs = Number.isFinite(timeout) && timeout > 0 ? timeout : SPEECH_TIMEOUT;
  const lang = typeof language === "string" && language
    ? language
    : String(globalThis.navigator?.language || "en-US");
  // Neural voice needs a way to play the WAV and AbortController to cancel the request.
  const neuralReady = Boolean((AudioContextClass || AudioClass) &&
    typeof globalThis.fetch === "function" && typeof AbortController === "function");
  const supported = Boolean(Recognizer && (neuralReady || (synth && Utterance)));

  let active = false;
  let phase = "idle";
  let destroyed = false;
  let attempt = 0; // invalidates late recognition/utterance/audio events from an earlier step
  let recognition = null;
  let utterance = null;
  let audioCtx = null;
  let source = null;
  let player = null;
  let blobUrl = null;
  let aborter = null;
  let deadline = 0;

  function move(next) {
    if (phase === next) return;
    phase = next;
    announce(next);
  }

  function stopAudio() {
    if (deadline) { clearTimeout(deadline); deadline = 0; }
    const controller = aborter;
    aborter = null;
    if (controller) { try { controller.abort(); } catch {} }
    const src = source;
    source = null;
    if (src) {
      src.onended = null;
      try { src.stop(); } catch {}
      try { src.disconnect(); } catch {}
    }
    const el = player;
    player = null;
    if (el) {
      el.onended = el.onerror = null;
      try { el.pause(); } catch {}
      try { el.removeAttribute?.("src"); } catch {}
    }
    if (blobUrl) {
      const url = blobUrl;
      blobUrl = null;
      try { globalThis.URL?.revokeObjectURL?.(url); } catch {}
    }
  }

  // Drop the mic and the voice, and make every in-flight handler stale.
  function release() {
    attempt += 1;
    const rec = recognition;
    recognition = null;
    if (rec) {
      rec.onresult = rec.onerror = rec.onend = null;
      try { rec.abort(); } catch {}
    }
    const line = utterance;
    utterance = null;
    if (line) line.onend = line.onerror = null;
    if (synth) { try { synth.cancel(); } catch {} }
    stopAudio();
  }

  function finish(message) {
    if (active) {
      active = false;
      release();
    }
    move("idle");
    if (message) fail(message);
  }

  function listen(token) {
    if (!active || destroyed || token !== attempt) return;
    const rec = new Recognizer();
    recognition = rec;
    let heard = false;
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (token !== attempt || phase !== "listening") return;
      const result = event?.results?.[event.resultIndex ?? 0];
      if (!result?.isFinal) return;
      const text = String(result[0]?.transcript || "").trim();
      if (!text) return;
      heard = true;
      recognition = null;
      rec.onresult = rec.onerror = rec.onend = null;
      try { rec.abort(); } catch {}
      move("thinking");
      said(text);
    };

    rec.onerror = (event) => {
      if (token !== attempt) return;
      const code = String(event?.error || "");
      if (code === "aborted") return;
      recognition = null;
      rec.onresult = rec.onerror = rec.onend = null;
      if (code === "no-speech") return finish(TEXT.silence);
      if (code === "not-allowed" || code === "service-not-allowed") return finish(TEXT.denied);
      if (code === "audio-capture") return finish(TEXT.noMic);
      if (code === "network") return finish(TEXT.network);
      finish(TEXT.failed);
    };

    // A recognizer that ends with nothing heard is silence, not an error.
    rec.onend = () => {
      if (token !== attempt || heard) return;
      recognition = null;
      rec.onresult = rec.onerror = rec.onend = null;
      finish(TEXT.silence);
    };

    move("listening");
    try { rec.start(); } catch { finish(TEXT.failed); }
  }

  function deviceSpeak(words) {
    if (destroyed || !active) return;
    if (!synth || !Utterance) return finish(TEXT.playback);
    const token = attempt;
    const line = new Utterance(words);
    line.lang = lang;
    utterance = line;
    line.onend = () => { if (token === attempt && active) listen(token); };
    line.onerror = () => { if (token === attempt && active) finish(TEXT.playback); };
    try { synth.speak(line); } catch { if (token === attempt && active) finish(TEXT.playback); }
  }

  function context() {
    if (!AudioContextClass) return null;
    if (!audioCtx || audioCtx.state === "closed") {
      try { audioCtx = new AudioContextClass(); } catch { audioCtx = null; }
    }
    return audioCtx;
  }

  // Call from the Start voice tap so mobile lets the decoded WAV play later.
  function unlock() {
    if (destroyed) return false;
    const ctx = context();
    if (!ctx) return false;
    try {
      if (ctx.state === "suspended") ctx.resume?.()?.catch?.(() => {});
      return true;
    } catch {
      return false;
    }
  }

  function playSource(decoded, token) {
    const ctx = context();
    if (!ctx) return false;
    try {
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(ctx.destination);
      let settled = false;
      src.onended = () => {
        if (settled || token !== attempt) return;
        settled = true;
        if (source === src) source = null;
        if (active) listen(token);
      };
      source = src;
      if (ctx.state === "suspended") {
        src.disconnect();
        source = null;
        return false;
      }
      src.start(0);
      return true;
    } catch {
      source = null;
      return false;
    }
  }

  function playElement(buffer, token) {
    if (token !== attempt || !active || destroyed) return Promise.resolve(true);
    if (!AudioClass || typeof globalThis.URL?.createObjectURL !== "function" || typeof Blob !== "function") {
      return Promise.resolve(false);
    }
    let url = "";
    try {
      url = globalThis.URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
    } catch {
      return Promise.resolve(false);
    }
    const el = new AudioClass(url);
    blobUrl = url;
    player = el;
    const drop = () => {
      if (blobUrl === url) {
        blobUrl = null;
        try { globalThis.URL.revokeObjectURL(url); } catch {}
      }
    };
    const detach = () => {
      el.onended = el.onerror = null;
      if (player === el) player = null;
      drop();
    };
    let settled = false;
    el.onended = () => {
      if (settled || token !== attempt) return;
      settled = true;
      detach();
      if (active) listen(token);
    };
    el.onerror = () => {
      if (settled || token !== attempt) return;
      settled = true;
      detach();
      if (active) finish(TEXT.playback);
    };
    try {
      const started = el.play();
      if (!started || typeof started.then !== "function") return Promise.resolve(true);
      return started.then(() => true, () => {
        if (token !== attempt) return true;
        detach();
        return false;
      });
    } catch {
      detach();
      return Promise.resolve(false);
    }
  }

  function playWav(buffer, token) {
    if (token !== attempt || !active) return Promise.resolve(true);
    const ctx = context();
    if (ctx && typeof ctx.decodeAudioData === "function") {
      let decoded = null;
      try { decoded = ctx.decodeAudioData(buffer.slice(0)); } catch { decoded = null; }
      if (decoded && typeof decoded.then === "function") {
        return decoded.then((audio) => {
          if (token !== attempt || !active) return true;
          if (audio && playSource(audio, token)) return true;
          return playElement(buffer, token);
        }, () => playElement(buffer, token));
      }
    }
    return playElement(buffer, token);
  }

  function speakNeural(words, token) {
    const controller = new AbortController();
    aborter = controller;
    const timer = setTimeout(() => { try { controller.abort(); } catch {} }, waitMs);
    deadline = timer;
    const clear = () => {
      clearTimeout(timer);
      if (deadline === timer) deadline = 0;
      if (aborter === controller) aborter = null;
    };
    let fellBack = false;
    const fallback = () => {
      if (fellBack || token !== attempt || !active) return;
      fellBack = true;
      clear();
      deviceSpeak(words);
    };

    globalThis.fetch(speechPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: words }),
      credentials: "same-origin",
      signal: controller.signal
    })
      .then((response) => {
        if (token !== attempt) return null;
        if (!response || !response.ok) throw new Error("speech unavailable");
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (token !== attempt || !buffer) return null;
        clear();
        return playWav(buffer, token).then((played) => {
          if (!played) fallback();
        });
      })
      .catch(fallback);
  }

  function speak(text) {
    const words = String(text ?? "").trim();
    if (destroyed || !active || !words) return false;
    if (!supported) { fail(TEXT.unsupported); return false; }
    release();
    const token = attempt;
    move("speaking");
    if (!neuralReady) deviceSpeak(words);
    else speakNeural(words, token);
    return true;
  }

  function start(textToSay) {
    if (destroyed) return false;
    if (!supported) { fail(TEXT.unsupported); return false; }
    if (neuralReady) unlock();
    release();
    active = true;
    move("idle");
    const words = String(textToSay ?? "").trim();
    return words ? speak(words) : true;
  }

  function stop() {
    if (!active && phase === "idle") return;
    active = false;
    release();
    move("idle");
  }

  const doc = globalThis.document;
  const onHide = () => { if (doc?.hidden) stop(); };
  if (doc?.addEventListener) doc.addEventListener("visibilitychange", onHide);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (doc?.removeEventListener) doc.removeEventListener("visibilitychange", onHide);
    stop();
    move("idle");
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      try { ctx.close?.(); } catch {}
    }
  }

  return {
    supported,
    get active() { return active; },
    start,
    speak,
    unlock,
    stop,
    destroy
  };
}
