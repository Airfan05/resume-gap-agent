import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-scout-users-${process.pid}-${Date.now()}.json`);
process.env.RGA_PASSWORD = "scout-test-pass";

const { SCOUT_PROMPT, validScoutTurns } = await import("../src/scout.mjs");
const { createServer } = await import("../server.mjs");

const RUN_A = "r_aaaaaaaaaaaaaaaa";
const RUN_B = "r_bbbbbbbbbbbbbbbb";

function analysis(id) {
  return {
    id,
    job: { title: "Platform Engineer" },
    fit: { score: 62 },
    summary: "Mail ahmad@example.com about the report.",
    strengths: [{ skill: "SQL", evidence: "Built SQL reports for inventory." }],
    requirements: [
      { skill: "SQL", text: "Build SQL reports", status: "met", evidence: "Built SQL reports." },
      { skill: "Terraform", text: "Manage infrastructure with Terraform", status: "missing", evidence: "" }
    ]
  };
}

async function listen(options) {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function login(base) {
  const res = await fetch(`${base}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "username=admin&password=scout-test-pass"
  });
  assert.equal(res.status, 303);
  return String(res.headers.get("set-cookie") || "").split(";")[0];
}

async function scout(base, cookie, body) {
  const res = await fetch(`${base}/api/scout`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return { res, data: await res.json().catch(() => ({})) };
}

test("the persona is read from soul.md into the exported prompt", async () => {
  const soul = (await fs.readFile(new URL("../src/soul.md", import.meta.url), "utf8")).trim();
  assert.ok(SCOUT_PROMPT.startsWith(soul));
  assert.match(SCOUT_PROMPT, /magpie/);
  assert.match(SCOUT_PROMPT, /spoken aloud/);
});

test("turns accept either opening role, end with the user, and stay within thirteen", () => {
  assert.equal(validScoutTurns([{ role: "user", text: "Hi" }]), true);
  assert.equal(validScoutTurns([{ role: "assistant", text: "Hello" }, { role: "user", text: "Hi" }]), true);
  const twelve = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "user" : "assistant", text: "x" }));
  assert.equal(validScoutTurns([{ role: "user", text: "Hi" }, ...twelve]), true);
  assert.equal(validScoutTurns([...twelve, { role: "user", text: "x" }, { role: "assistant", text: "x" }]), false);
  assert.equal(validScoutTurns([]), false);
  assert.equal(validScoutTurns([{ role: "assistant", text: "Only" }]), false);
  assert.equal(validScoutTurns([{ role: "user", text: "Hi" }, { role: "user", text: "Again" }]), false);
  assert.equal(validScoutTurns([{ role: "user", text: "x".repeat(2001) }]), false);
  assert.equal(validScoutTurns([{ role: "user", text: "   " }]), false);
  assert.equal(validScoutTurns([], true), true);
  assert.equal(validScoutTurns([{ role: "user", text: "Hi" }], true), false);
});

test("an opening is a separate grounded model reply that keeps ownership and redaction", async () => {
  const seen = [];
  const { server, base } = await listen({
    readAnalysis: async (id, owner) => (id === RUN_A && owner === "admin" ? analysis(id) : null),
    chat: async ({ system, user }) => {
      assert.equal(system, SCOUT_PROMPT);
      const parsed = JSON.parse(user);
      seen.push(parsed);
      if (parsed.opening) {
        assert.deepEqual(parsed.conversation, []);
        if (!parsed.report) return { data: { reply: "No report yet. Where are you aiming?" } };
        assert.equal(parsed.report.role, "Platform Engineer");
        assert.equal(parsed.report.summary.includes("ahmad@example.com"), false);
        assert.match(parsed.report.summary, /\[email\]/);
        return { data: { reply: "The SQL evidence is solid; Terraform is the gap worth talking about." } };
      }
      assert.equal(parsed.opening, false);
      assert.equal(parsed.conversation.length, 2);
      assert.equal(parsed.conversation.at(-1).text, "Mail [email]");
      return { data: { reply: "Start with the Terraform project you keep postponing." } };
    }
  });
  try {
    const noReport = (await scout(base, "", { opening: true, turns: [] })).res;
    assert.equal(noReport.status, 401);

    const cookie = await login(base);
    assert.equal((await scout(base, cookie, { opening: true, turns: [], runId: RUN_B })).res.status, 404);
    assert.equal((await scout(base, cookie, { opening: true, turns: [{ role: "user", text: "Hi" }] })).res.status, 400);
    assert.equal(seen.length, 0);

    const plain = await scout(base, cookie, { opening: true, turns: [] });
    assert.deepEqual(plain.data, { reply: "No report yet. Where are you aiming?" });

    const grounded = await scout(base, cookie, { opening: true, turns: [], runId: RUN_A });
    assert.equal(grounded.res.status, 200);
    assert.match(grounded.data.reply, /Terraform/);

    const continued = await scout(base, cookie, {
      runId: RUN_A,
      turns: [
        { role: "assistant", text: "SQL looks strong." },
        { role: "user", text: "Mail ahmad@example.com" }
      ]
    });
    assert.equal(continued.res.status, 200);
    assert.equal(seen.length, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the opening is charged against the same coaching limit", async () => {
  let calls = 0;
  const { server, base } = await listen({
    coachLimit: 1,
    chat: async () => {
      calls += 1;
      return { data: { reply: "Hello there." } };
    }
  });
  try {
    const cookie = await login(base);
    assert.equal((await scout(base, cookie, { opening: true, turns: [] })).res.status, 200);
    const limited = await scout(base, cookie, { opening: true, turns: [] });
    assert.equal(limited.res.status, 429);
    assert.match(limited.data.error, /limit/);
    assert.equal(calls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
