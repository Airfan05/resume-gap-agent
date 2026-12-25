import test from "node:test";
import assert from "node:assert/strict";
import { createScoutVoice } from "../public/scout-voice.js";

const KEYS = ["SpeechRecognition", "webkitSpeechRecognition", "SpeechSynthesisUtterance", "speechSynthesis", "document"];

// A browser-shaped fake: no timers, no DOM beyond the one visibility listener.
function install() {
  const saved = KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const spoken = [];
  const log = { start: 0, abort: 0, cancel: 0 };
  const instances = [];
  let current = null;

  class FakeRecognition {
    constructor() {
      this.onresult = this.onerror = this.onend = null;
      instances.push(this);
    }
    start() { log.start += 1; }
    abort() { log.abort += 1; }
  }
  class FakeUtterance {
    constructor(text) { this.text = text; }
  }
  const synth = {
    speak(line) { spoken.push(line); current = line; },
    cancel() {
      log.cancel += 1;
      const line = current;
      current = null;
      line?.onend?.(); // browsers fire onend on cancel; the guard must absorb it
    }
  };
  const doc = {
    hidden: false,
    listeners: [],
    addEventListener(type, fn) { if (type === "visibilitychange") doc.listeners.push(fn); },
    removeEventListener(type, fn) { doc.listeners = doc.listeners.filter((item) => item !== fn); }
  };

  globalThis.SpeechRecognition = FakeRecognition;
  delete globalThis.webkitSpeechRecognition;
  globalThis.SpeechSynthesisUtterance = FakeUtterance;
  globalThis.speechSynthesis = synth;
  globalThis.document = doc;

  const api = {
    log, spoken, doc,
    rec: () => instances.at(-1),
    hide() { doc.hidden = true; for (const fn of doc.listeners) fn(); },
    endSpeech() { const line = current; current = null; line?.onend?.(); },
    partial(text) {
      api.rec().onresult?.({ resultIndex: 0, results: [{ 0: { transcript: text }, isFinal: false }] });
    },
    result(text) {
      api.rec().onresult?.({ resultIndex: 0, results: [{ 0: { transcript: text }, isFinal: true }] });
    },
    error(code) { api.rec().onerror?.({ error: code }); },
    ended() { api.rec().onend?.(); },
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    }
  };
  return api;
}

function harness(options = {}) {
  const heard = [];
  const states = [];
  const errors = [];
  const voice = createScoutVoice({
    ...options,
    onTranscript: (text) => heard.push(text),
    onState: (state) => states.push(state),
    onError: (message) => errors.push(message)
  });
  return { voice, heard, states, errors };
}

test("without speech support the session stays off and points at typing", () => {
  const { voice, states, errors } = harness();
  assert.equal(voice.supported, false);
  assert.equal(voice.active, false);
  assert.equal(voice.start("Hi"), false);
  assert.equal(voice.active, false);
  assert.equal(states.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /type your message/i);
});

test("Scout speaks first, takes one final utterance, then listens after the reply", () => {
  const fakes = install();
  try {
    const { voice, heard, states } = harness();
    assert.equal(voice.supported, true);
    assert.equal(voice.start("Hi, I'm Scout."), true);
    assert.equal(voice.active, true);
    assert.deepEqual(states, ["speaking"]);
    assert.equal(fakes.spoken[0].text, "Hi, I'm Scout.");
    assert.equal(fakes.log.start, 0);

    fakes.endSpeech();
    assert.deepEqual(states, ["speaking", "listening"]);
    assert.equal(fakes.log.start, 1);

    fakes.partial("I need a");
    assert.deepEqual(heard, []);
    assert.deepEqual(states, ["speaking", "listening"]);

    fakes.result("I need a platform engineer role");
    assert.deepEqual(heard, ["I need a platform engineer role"]);
    assert.deepEqual(states, ["speaking", "listening", "thinking"]);
    assert.equal(fakes.log.abort, 1);

    fakes.result("late duplicate");
    assert.deepEqual(heard, ["I need a platform engineer role"]);

    voice.speak("Here is what your resume shows.");
    assert.equal(voice.active, true);
    assert.equal(states.at(-1), "speaking");
    assert.equal(fakes.spoken.at(-1).text, "Here is what your resume shows.");

    fakes.endSpeech();
    assert.equal(states.at(-1), "listening");
    assert.equal(fakes.log.start, 2);
  } finally {
    fakes.restore();
  }
});

test("an empty start waits for the greeting to be spoken", () => {
  const fakes = install();
  try {
    const { voice, states } = harness();
    assert.equal(voice.start(""), true);
    assert.equal(voice.active, true);
    assert.deepEqual(states, []);
    assert.equal(fakes.log.start, 0);
    assert.equal(fakes.spoken.length, 0);

    voice.speak("Welcome back.");
    assert.deepEqual(states, ["speaking"]);
    fakes.endSpeech();
    assert.deepEqual(states, ["speaking", "listening"]);
    assert.equal(fakes.log.start, 1);
  } finally {
    fakes.restore();
  }
});

test("stop drops the mic and the voice, and late events are ignored", () => {
  const fakes = install();
  try {
    const { voice, heard, states } = harness();
    voice.start("Hi.");
    fakes.endSpeech();
    assert.equal(states.at(-1), "listening");

    voice.stop();
    assert.equal(voice.active, false);
    assert.equal(states.at(-1), "idle");
    assert.ok(fakes.log.abort >= 1);
    assert.ok(fakes.log.cancel >= 1);

    fakes.ended();
    fakes.error("network");
    fakes.result("too late");
    assert.deepEqual(heard, []);
    assert.equal(states.at(-1), "idle");
  } finally {
    fakes.restore();
  }
});

test("hiding the page ends the session and destroy is final", () => {
  const fakes = install();
  try {
    const { voice, heard, states } = harness();
    voice.start("Hi.");
    fakes.endSpeech();
    assert.equal(states.at(-1), "listening");

    fakes.hide();
    assert.equal(voice.active, false);
    assert.equal(states.at(-1), "idle");
    assert.ok(fakes.log.abort >= 1);

    voice.destroy();
    voice.destroy();
    assert.equal(fakes.doc.listeners.length, 0);
    assert.equal(voice.start("again"), false);
    fakes.result("too late");
    assert.deepEqual(heard, []);
  } finally {
    fakes.restore();
  }
});

test("silence and a bare end ask for a retry instead of hanging", () => {
  const fakes = install();
  try {
    const { voice, states, errors } = harness();
    voice.start("Hi.");
    fakes.endSpeech();
    fakes.error("no-speech");
    assert.equal(voice.active, false);
    assert.equal(states.at(-1), "idle");
    assert.match(errors[0], /didn't catch/i);

    fakes.ended();
    assert.equal(errors.length, 1);

    voice.start("Hi again.");
    fakes.endSpeech();
    fakes.ended();
    assert.equal(errors.length, 2);
    assert.match(errors[1], /didn't catch/i);
    assert.equal(voice.active, false);
  } finally {
    fakes.restore();
  }
});

test("blocked, missing and offline microphones get plain-language fallbacks", () => {
  const fakes = install();
  try {
    const cases = [
      ["not-allowed", /microphone access is blocked/i],
      ["audio-capture", /no microphone/i],
      ["network", /connection/i],
      ["unknown-error", /voice input stopped/i]
    ];
    for (const [code, pattern] of cases) {
      const { voice, errors } = harness();
      voice.start("Hi.");
      fakes.endSpeech();
      fakes.error(code);
      assert.equal(voice.active, false);
      assert.equal(errors.length, 1);
      assert.match(errors[0], pattern);
    }
  } finally {
    fakes.restore();
  }
});

// --- Neural voice: same-origin WAV, Web Audio playback, cancellation -------------

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// Adds the browser pieces the neural path needs on top of the speech fakes.
function installNeural({ reply = "ok", audioContext = true, audioElement = false } = {}) {
  const fakes = install();
  const keys = ["AudioContext", "Audio", "fetch"];
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const realCreate = typeof URL.createObjectURL === "function" ? URL.createObjectURL : null;
  const realRevoke = typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL : null;
  const calls = [];
  const sources = [];
  const elements = [];
  const urls = { created: [], revoked: [] };

  URL.createObjectURL = () => {
    const url = `blob:test-${urls.created.length + 1}`;
    urls.created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => { urls.revoked.push(url); };

  const ctx = {
    state: "suspended",
    destination: {},
    resumed: 0,
    closed: 0,
    decodes: 0,
    resume() { ctx.resumed += 1; ctx.state = "running"; return Promise.resolve(); },
    close() { ctx.closed += 1; ctx.state = "closed"; return Promise.resolve(); },
    decodeAudioData(buffer) { ctx.decodes += 1; return Promise.resolve({ duration: 1, data: buffer }); },
    createBufferSource() {
      const src = {
        started: 0,
        stopped: 0,
        onended: null,
        buffer: null,
        connect(node) { this.connected = node; },
        disconnect() {},
        start() { this.started += 1; },
        stop() { this.stopped += 1; }
      };
      sources.push(src);
      return src;
    }
  };
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.played = 0;
      this.paused = 0;
      this.onended = this.onerror = null;
      elements.push(this);
    }
    play() { this.played += 1; return Promise.resolve(); }
    pause() { this.paused += 1; }
    removeAttribute(name) { if (name === "src") this.src = ""; }
  }

  if (audioContext) globalThis.AudioContext = function FakeAudioContext() { return ctx; };
  else delete globalThis.AudioContext;
  if (audioElement) globalThis.Audio = FakeAudio;
  else delete globalThis.Audio;

  globalThis.fetch = (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body, credentials: init.credentials, signal: init.signal });
    if (reply === "pending") {
      return new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException("Aborted", "AbortError"));
        if (init.signal?.aborted) abort();
        else init.signal?.addEventListener("abort", abort);
      });
    }
    if (reply === "fail") {
      return Promise.resolve({ ok: false, status: 503, arrayBuffer: async () => new ArrayBuffer(0) });
    }
    const bytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]);
    return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(0) });
  };

  return {
    ...fakes,
    calls, ctx, sources, elements, urls,
    restore() {
      fakes.restore();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
      if (realCreate) URL.createObjectURL = realCreate;
      else delete URL.createObjectURL;
      if (realRevoke) URL.revokeObjectURL = realRevoke;
      else delete URL.revokeObjectURL;
    }
  };
}

test("an English reply plays the server WAV and the mic reopens only after it ends", async () => {
  const fakes = installNeural();
  try {
    const { voice, states } = harness();
    assert.equal(voice.start("Hi."), true);
    assert.deepEqual(states, ["speaking"]);
    assert.equal(fakes.calls.length, 1);
    assert.equal(fakes.calls[0].url, "/api/scout/speech");
    assert.equal(fakes.calls[0].method, "POST");
    assert.equal(fakes.calls[0].credentials, "same-origin");
    assert.deepEqual(JSON.parse(fakes.calls[0].body), { text: "Hi." });
    assert.equal(fakes.spoken.length, 0);
    assert.equal(fakes.log.start, 0);

    await flush();
    assert.equal(fakes.ctx.decodes, 1);
    assert.equal(fakes.sources.length, 1);
    assert.equal(fakes.sources[0].started, 1);
    assert.equal(fakes.log.start, 0);

    fakes.sources[0].onended();
    assert.deepEqual(states, ["speaking", "listening"]);
    assert.equal(fakes.log.start, 1);

    fakes.sources[0].onended();
    assert.equal(fakes.log.start, 1, "a duplicate end reopened the mic");
  } finally {
    fakes.restore();
  }
});

test("unlock arms the audio context on the Start voice tap and destroy closes it", () => {
  const fakes = installNeural();
  try {
    const { voice } = harness();
    assert.equal(voice.unlock(), true);
    assert.equal(fakes.ctx.resumed, 1);
    assert.equal(voice.unlock(), true);
    assert.equal(fakes.ctx.resumed, 1, "unlock built or resumed the context twice");
    voice.destroy();
    assert.equal(fakes.ctx.closed, 1);
  } finally {
    fakes.restore();
  }
});

test("a non-English browser can play Scout’s multilingual voice", async () => {
  const fakes = installNeural();
  try {
    const { voice, states } = harness({ language: "es-MX" });
    voice.unlock();
    voice.start("Hola.");
    await flush();
    assert.equal(fakes.calls.length, 1);
    assert.equal(fakes.spoken.length, 0);
    assert.deepEqual(states, ["speaking"]);
    fakes.sources[0].onended();
    assert.deepEqual(states, ["speaking", "listening"]);
  } finally {
    fakes.restore();
  }
});

test("a failed or timed-out WAV falls back to the device voice exactly once", async () => {
  let fakes = installNeural({ reply: "fail" });
  try {
    const { voice, states } = harness();
    voice.start("Hi.");
    await flush();
    assert.equal(fakes.spoken.length, 1);
    assert.equal(fakes.spoken[0].text, "Hi.");
    assert.equal(fakes.sources.length, 0);
    fakes.endSpeech();
    assert.deepEqual(states, ["speaking", "listening"]);
  } finally {
    fakes.restore();
  }

  fakes = installNeural({ reply: "pending" });
  try {
    const { voice, states } = harness({ timeout: 20 });
    voice.start("Hi again.");
    await flush(60);
    assert.equal(fakes.calls[0].signal.aborted, true);
    assert.equal(fakes.spoken.length, 1);
    assert.equal(fakes.spoken[0].text, "Hi again.");
    assert.deepEqual(states, ["speaking"]);
  } finally {
    fakes.restore();
  }
});

test("stopping mid-request aborts the fetch, speaks nothing and leaves the mic closed", async () => {
  const fakes = installNeural({ reply: "pending" });
  try {
    const { voice, states } = harness();
    voice.start("Hi.");
    assert.equal(fakes.calls.length, 1);
    voice.stop();
    assert.equal(fakes.calls[0].signal.aborted, true);
    await flush(20);
    assert.equal(fakes.spoken.length, 0);
    assert.equal(fakes.log.start, 0);
    assert.deepEqual(states, ["speaking", "idle"]);
    assert.equal(voice.active, false);
  } finally {
    fakes.restore();
  }
});

test("without Web Audio the WAV plays through an audio element and its blob URL is revoked", async () => {
  const fakes = installNeural({ audioContext: false, audioElement: true });
  try {
    const { voice, states } = harness();
    voice.start("Hi.");
    await flush();
    assert.equal(fakes.spoken.length, 0);
    assert.equal(fakes.elements.length, 1);
    assert.equal(fakes.elements[0].played, 1);
    assert.equal(fakes.elements[0].src, fakes.urls.created[0]);

    fakes.elements[0].onended();
    assert.deepEqual(states, ["speaking", "listening"]);

    voice.start("Again.");
    await flush();
    assert.equal(fakes.elements.length, 2);
    voice.stop();
    assert.equal(fakes.elements[1].paused, 1);
    assert.deepEqual(fakes.urls.revoked, fakes.urls.created);
    assert.equal(fakes.log.start, 1, "cancelling a reply reopened the mic");
  } finally {
    fakes.restore();
  }
});
