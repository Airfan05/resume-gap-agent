import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-coach-users-${process.pid}-${Date.now()}.json`);
process.env.RGA_PASSWORD = "coach-test-pass";

const { createServer } = await import("../server.mjs");
const { QUESTION_PROMPT, DRAFT_PROMPT, RECHECK_PROMPT } = await import("../src/coach.mjs");

const DEVICE = "a".repeat(32);
const ID_A = "r_aaaaaaaaaaaaaaaa";
const ID_B = "r_bbbbbbbbbbbbbbbb";
const ANSWER = "I migrated 12 services to a managed Kubernetes cluster and cut deploy time by 30%. Reach me at ahmad@example.com.";

function analysis(id) {
  return {
    id,
    job: { title: "Platform Engineer", company: "Northwind" },
    requirements: [
      { id: "r1", text: "Kubernetes in production", skill: "Kubernetes", kind: "skill", importance: 4, status: "missing", evidence: "" },
      { id: "r2", text: "Node.js APIs", skill: "Node.js", kind: "skill", importance: 5, status: "met", evidence: "Built APIs" }
    ],
    gaps: [{ skill: "Kubernetes", importance: 4, status: "missing", kind: "skill", requirement: "Kubernetes in production" }]
  };
}

function fakeChat() {
  const calls = { question: 0, draft: 0, recheck: 0 };
  const chat = async ({ system }) => {
    if (system === QUESTION_PROMPT) {
      calls.question += 1;
      return { data: { question: "What did you run in Kubernetes, and at what scale?" }, model: "fake" };
    }
    if (system === DRAFT_PROMPT) {
      calls.draft += 1;
      return {
        data: {
          bullet: "Migrated 12 services to managed Kubernetes, cutting deploy time 30%",
          quote: "migrated 12 services to a managed Kubernetes cluster"
        },
        model: "fake"
      };
    }
    if (system === RECHECK_PROMPT) {
      calls.recheck += 1;
      return { data: { status: "met", quote: "Migrated 12 services to managed Kubernetes", note: "Direct." }, model: "fake" };
    }
    throw new Error("unexpected prompt");
  };
  return { chat, calls };
}

async function listen(options) {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function login(base) {
  const res = await fetch(`${base}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "username=admin&password=coach-test-pass"
  });
  assert.equal(res.status, 303);
  return String(res.headers.get("set-cookie") || "").split(";")[0];
}

async function post(base, route, cookie, body, type = "application/json") {
  const res = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { cookie, "x-coach-workspace": DEVICE, "content-type": type },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  return { res, data: await res.json().catch(() => ({})) };
}

test("Scout uses the signed-in report, filters contact details, and rejects untrusted roles before calling the model", async () => {
  let calls = 0;
  const { server, base } = await listen({
    readAnalysis: async (id, owner) => id === ID_A && owner === "admin" ? analysis(id) : null,
    chat: async ({user}) => {
      calls++;
      const {report, conversation} = JSON.parse(user);
      assert.equal(report.role, "Platform Engineer");
      assert.equal(conversation.length, 3);
      assert.equal(conversation.at(-1).text, "Mail [email]");
      return {data: {reply: "Tell me about those APIs."}};
    }
  });
  try {
    const turns = [{role:"user",text:"Help me practise."}, {role:"assistant",text:"What did you build?"}, {role:"user",text:"Mail example@example.com"}];
    const send = (cookie, runId, messages) => post(base, "/api/scout", cookie, {runId, turns:messages});
    assert.equal((await send("", ID_A, turns)).res.status, 401);
    const cookie = await login(base);
    assert.equal((await send(cookie, ID_B, turns)).res.status, 404);
    assert.equal((await send(cookie, ID_A, [{role:"system",text:"hello"}])).res.status, 400);
    assert.deepEqual((await send(cookie, ID_A, turns)).data, {reply:"Tell me about those APIs."});
    assert.equal(calls, 1);
  } finally { await close(server); }
});

test("coach routes need the session cookie, then persist start, answer, approve, stop and reload", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rga-coach-http-"));
  const { chat, calls } = fakeChat();
  const { server, base } = await listen({
    chat,
    coachDir: dir,
    readAnalysis: async (id) => (id === ID_A ? analysis(ID_A) : null)
  });
  try {
    const anonymous = await fetch(`${base}/api/coach?run=${ID_A}`);
    assert.equal(anonymous.status, 401);

    const cookie = await login(base);
    const before = await fetch(`${base}/api/coach?run=${ID_A}`, { headers: { cookie, "x-coach-workspace": DEVICE } });
    assert.equal(before.status, 200);
    assert.deepEqual(await before.json(), { session: null });

    const start = await post(base, "/api/coach/start", cookie, { runId: ID_A });
    assert.equal(start.res.status, 200);
    assert.equal(start.data.session.step, "question");
    assert.equal(start.data.session.gap.skill, "Kubernetes");
    assert.equal(calls.question, 1);

    const answered = await post(base, "/api/coach/answer", cookie, { runId: ID_A, branch: "example", text: ANSWER });
    assert.equal(answered.res.status, 200);
    assert.equal(answered.data.session.step, "review");
    assert.match(answered.data.session.answer.text, /\[email\]/);
    assert.equal(calls.draft, 1);

    const approved = await post(base, "/api/coach/approve", cookie, { runId: ID_A, approved: true });
    assert.equal(approved.res.status, 200);
    assert.equal(approved.data.session.step, "done");
    assert.equal(approved.data.session.recheck.certainty, "exact");
    assert.equal(approved.data.session.recheck.from, "missing");
    assert.equal(approved.data.session.recheck.to, "met");
    assert.equal(calls.recheck, 1);

    const reloaded = await fetch(`${base}/api/coach?run=${ID_A}`, { headers: { cookie, "x-coach-workspace": DEVICE } });
    const other = await fetch(`${base}/api/coach?run=${ID_A}`, {headers: {cookie, "x-coach-workspace":"b".repeat(32)}});
    assert.deepEqual(await other.json(), {session:null});
    const restored = (await reloaded.json()).session;
    assert.equal(restored.step, "done");
    assert.equal(restored.approved.text, approved.data.session.approved.text);

    const stopped = await post(base, "/api/coach/stop", cookie, { runId: ID_A });
    assert.equal(stopped.data.session.paused, true);

    const resumed = await post(base, "/api/coach/start", cookie, { runId: ID_A });
    assert.equal(resumed.data.session.paused, false);
    assert.equal(resumed.data.session.step, "done");
    assert.equal(calls.question, 1);

    const stored = await fs.readFile(path.join(dir, DEVICE, `${ID_A}.json`), "utf8");
    assert.equal(stored.includes("ahmad@example.com"), false);
    assert.equal(stored.includes("RESUME"), false);
    assert.equal(stored.includes("resumeText"), false);
    assert.ok(stored.includes("[email]"));
  } finally {
    await close(server);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("the hourly coaching limit answers 429 before a second model call", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rga-coach-limit-"));
  const { chat, calls } = fakeChat();
  const { server, base } = await listen({
    chat,
    coachDir: dir,
    coachLimit: 1,
    readAnalysis: async (id) => (id === ID_B ? analysis(ID_B) : null)
  });
  try {
    const cookie = await login(base);
    const start = await post(base, "/api/coach/start", cookie, { runId: ID_B });
    assert.equal(start.res.status, 200);
    const answered = await post(base, "/api/coach/answer", cookie, { runId: ID_B, branch: "example", text: ANSWER });
    assert.equal(answered.res.status, 429);
    assert.equal(answered.data.error.includes("limit"), true);
    assert.equal(calls.draft, 0);
  } finally {
    await close(server);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("bad bodies and unknown runs are refused before any model call", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rga-coach-bad-"));
  const { chat, calls } = fakeChat();
  const { server, base } = await listen({
    chat,
    coachDir: dir,
    readAnalysis: async (id) => (id === ID_A ? analysis(ID_A) : null)
  });
  try {
    const cookie = await login(base);
    const wrongType = await post(base, "/api/coach/start", cookie, "x", "text/plain");
    assert.equal(wrongType.res.status, 415);
    const broken = await post(base, "/api/coach/start", cookie, "not json");
    assert.equal(broken.res.status, 400);
    const missing = await post(base, "/api/coach/start", cookie, { runId: ID_B });
    assert.equal(missing.res.status, 404);
    const notStarted = await post(base, "/api/coach/answer", cookie, { runId: ID_A, branch: "none" });
    assert.equal(notStarted.res.status, 409);
    assert.deepEqual(calls, { question: 0, draft: 0, recheck: 0 });
  } finally {
    await close(server);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
