import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-speech-users-${process.pid}-${Date.now()}.json`);
process.env.RGA_PASSWORD = "speech-test-pass";

const { createServer } = await import("../server.mjs");
const { createScoutSpeech, MODEL, VOICE, MAX_TEXT } = await import("../src/scout-speech.mjs");

const MESSAGE = "I built the access network. Ask me one question.";
const CONFIG = () => ({ baseUrl: "https://api.example.test/v1", apiKey: "test-key" });

function wav(bytes = 96) {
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

async function listen(options) {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function login(base) {
  const res = await fetch(`${base}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "username=admin&password=speech-test-pass"
  });
  assert.equal(res.status, 303);
  return String(res.headers.get("set-cookie") || "").split(";")[0];
}

function speak(base, cookie, body, type = "application/json") {
  return fetch(`${base}/api/scout/speech`, {
    method: "POST",
    headers: { cookie, "content-type": type },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

test("the voice route needs a session, JSON, and a message inside the limit", async () => {
  const fetcher = fakeFetch(() => good());
  const speech = createScoutSpeech({ fetch: fetcher, config: CONFIG, limit: 5 });
  const { server, base } = await listen({ speech });
  try {
    assert.equal((await speak(base, "", { text: MESSAGE })).status, 401);

    const cookie = await login(base);
    assert.equal((await speak(base, cookie, MESSAGE, "text/plain")).status, 415);
    assert.equal((await speak(base, cookie, "{not json")).status, 400);
    assert.equal((await speak(base, cookie, {})).status, 400);
    assert.equal((await speak(base, cookie, { text: "x".repeat(MAX_TEXT + 1) })).status, 400);
    assert.equal((await speak(base, cookie, { text: "   " })).status, 400);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    await close(server);
  }
});

test("a message comes back as no-store WAV from one provider call", async () => {
  const audio = wav();
  const fetcher = fakeFetch(() => good(audio));
  const speech = createScoutSpeech({ fetch: fetcher, config: CONFIG, limit: 5 });
  const { server, base } = await listen({ speech });
  try {
    const cookie = await login(base);
    const res = await speak(base, cookie, { text: `  ${MESSAGE}  ` });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "audio/wav");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");

    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(Number(res.headers.get("content-length")), body.length);
    assert.deepEqual(body, audio);

    assert.equal(fetcher.calls.length, 1);
    assert.equal(fetcher.calls[0].url, "https://api.example.test/v1/audio/speech");
    assert.deepEqual(JSON.parse(fetcher.calls[0].init.body).input, MESSAGE);
    assert.deepEqual(
      {
        model: JSON.parse(fetcher.calls[0].init.body).model,
        voice: JSON.parse(fetcher.calls[0].init.body).voice,
        format: JSON.parse(fetcher.calls[0].init.body).response_format
      },
      { model: MODEL, voice: VOICE, format: "wav" }
    );
  } finally {
    await close(server);
  }
});

test("busy and failing providers answer with a retryable status, never a hang", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let providerCalls = 0;
  const fetcher = fakeFetch(async () => {
    providerCalls += 1;
    if (providerCalls === 2) throw new Error("provider exploded");
    await gate;
    return good();
  });
  const speech = createScoutSpeech({ fetch: fetcher, config: CONFIG, limit: 10, timeoutMs: 3000 });
  const { server, base } = await listen({ speech });
  try {
    const cookie = await login(base);
    const pending = speak(base, cookie, { text: "First." });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const busy = await speak(base, cookie, { text: "Second." });
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get("retry-after"), "5");

    release();
    assert.equal((await pending).status, 200);

    const failed = await speak(base, cookie, { text: "Third." });
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get("retry-after"), "30");
    assert.match((await failed.json()).error, /unavailable/i);
    assert.equal(providerCalls, 2);
  } finally {
    await close(server);
  }
});
