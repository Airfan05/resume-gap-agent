import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CoachError,
  QUESTION_PROMPT,
  DRAFT_PROMPT,
  RECHECK_PROMPT,
  pickMaterialGap,
  askQuestion,
  startSession,
  answerSession,
  approveSession,
  stopSession,
  saveCoachSession,
  readCoachSession
} from "../src/coach.mjs";

const RUN = "r_0123456789abcdef";

const ANALYSIS = {
  id: RUN,
  job: { title: "Platform Engineer", company: "Northwind" },
  requirements: [
    { id: "r1", text: "Kubernetes in production", skill: "Kubernetes", kind: "skill", importance: 4, status: "missing", evidence: "" },
    { id: "r2", text: "Node.js APIs", skill: "Node.js", kind: "skill", importance: 5, status: "met", evidence: "Built REST APIs in Node.js" },
    { id: "r3", text: "Terraform infrastructure", skill: "Terraform", kind: "skill", importance: 3, status: "partial", evidence: "Wrote some HCL" },
    { id: "r4", text: "Docker containers", skill: "Docker", kind: "skill", importance: 4, status: "missing", evidence: "" },
    { id: "r5", text: "Availability in January", skill: "January start", kind: "logistics", importance: 3, status: "missing", evidence: "" }
  ],
  gaps: [
    { skill: "Kubernetes", importance: 4, status: "missing", kind: "skill", requirement: "Kubernetes in production" },
    { skill: "Docker", importance: 4, status: "missing", kind: "skill", requirement: "Docker containers" },
    { skill: "Terraform", importance: 3, status: "partial", kind: "skill", requirement: "Terraform infrastructure" },
    { skill: "January start", importance: 3, status: "missing", kind: "logistics", requirement: "Availability in January" }
  ]
};

const ANSWER = "I migrated 12 services to a managed Kubernetes cluster and cut deploy time by 30%.";
const DRAFT_REPLY = {
  bullet: "Migrated 12 services to managed Kubernetes, cutting deploy time 30%",
  quote: "migrated 12 services to a managed Kubernetes cluster"
};

function fakeChat(replies) {
  const calls = [];
  const chat = async (options) => {
    calls.push(options);
    const reply = replies[options.system];
    if (typeof reply === "function") return { data: await reply(options), model: "fake" };
    if (!reply) throw new Error("no fake reply for this prompt");
    return { data: reply, model: "fake" };
  };
  chat.calls = calls;
  return chat;
}

function started(overrides = {}) {
  return {
    version: 1,
    runId: RUN,
    step: "question",
    paused: false,
    gap: { id: "r1", skill: "Kubernetes", requirement: "Kubernetes in production", importance: 4, status: "missing", kind: "skill" },
    question: "What did you run in Kubernetes, and at what scale?",
    questionSource: "fake",
    answer: null,
    draft: null,
    approved: null,
    recheck: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    ...overrides
  };
}

function reviewed(overrides = {}) {
  return started({
    step: "review",
    answer: { branch: "example", text: ANSWER, at: "2026-12-05T00:00:01.000Z" },
    draft: { ...DRAFT_REPLY, grounded: true, fallback: false, note: "" },
    ...overrides
  });
}

test("the highest material skill gap wins, before logistics and met skills", () => {
  assert.equal(pickMaterialGap(ANALYSIS).skill, "Kubernetes");
  assert.equal(pickMaterialGap({ gaps: [{ skill: "X", kind: "logistics", status: "missing", importance: 5 }] }), null);
  assert.equal(pickMaterialGap({ gaps: [{ skill: "X", kind: "skill", status: "met", importance: 5 }] }), null);
});

test("a missing skill outranks a partial one at the same weight", () => {
  const gap = pickMaterialGap({
    gaps: [
      { skill: "Partial", kind: "skill", status: "partial", importance: 4 },
      { skill: "Missing", kind: "skill", status: "missing", importance: 4 }
    ]
  });
  assert.equal(gap.skill, "Missing");
});

test("the question is one bounded model question and the fallback still names the skill", async () => {
  const chat = fakeChat({ [QUESTION_PROMPT]: { question: "  \"What did you run in Kubernetes, at what scale?\"  " } });
  const asked = await askQuestion({ analysis: ANALYSIS, gap: pickMaterialGap(ANALYSIS), chat });
  assert.equal(asked.question, "What did you run in Kubernetes, at what scale?");
  assert.equal(asked.source, "model");
  assert.match(chat.calls[0].user, /Kubernetes/);
  assert.match(chat.calls[0].user, /Kubernetes in production/);

  const long = fakeChat({ [QUESTION_PROMPT]: { question: "x".repeat(400) } });
  const bounded = await askQuestion({ analysis: ANALYSIS, gap: pickMaterialGap(ANALYSIS), chat: long });
  assert.equal(bounded.source, "fallback");
  assert.match(bounded.question, /Kubernetes/);
  assert.ok(bounded.question.endsWith("?"));

  const down = fakeChat({});
  const fallback = await askQuestion({ analysis: ANALYSIS, gap: pickMaterialGap(ANALYSIS), chat: down });
  assert.equal(fallback.source, "fallback");
});

test("a session starts at the question step and never carries the resume", async () => {
  const chat = fakeChat({ [QUESTION_PROMPT]: { question: "What did you run in Kubernetes?" } });
  const session = await startSession(ANALYSIS, { chat });
  assert.equal(session.step, "question");
  assert.equal(session.runId, RUN);
  assert.deepEqual(session.gap, {
    id: "r1",
    skill: "Kubernetes",
    requirement: "Kubernetes in production",
    importance: 4,
    status: "missing",
    kind: "skill"
  });
  assert.equal(session.question, "What did you run in Kubernetes?");
  assert.equal("resume" in session, false);
  assert.equal("resumeText" in session, false);
});

test("no coachable gap returns no session", async () => {
  const session = await startSession({ id: RUN, gaps: [{ skill: "Start date", kind: "logistics", status: "missing", importance: 5 }] });
  assert.equal(session, null);
});

test("the no-example branch drafts nothing", async () => {
  const session = await answerSession(ANALYSIS, started(), { branch: "none" });
  assert.equal(session.step, "none");
  assert.equal(session.draft, null);
  assert.equal(session.answer.branch, "none");
});

test("a short answer is refused before any draft call", async () => {
  const chat = fakeChat({ [DRAFT_PROMPT]: DRAFT_REPLY });
  await assert.rejects(
    () => answerSession(ANALYSIS, started(), { branch: "example", text: "did stuff" }, { chat }),
    (err) => err instanceof CoachError && err.status === 400
  );
  assert.equal(chat.calls.length, 0);
});

test("the answer is redacted before it is kept", async () => {
  const chat = fakeChat({ [DRAFT_PROMPT]: DRAFT_REPLY });
  const session = await answerSession(
    ANALYSIS,
    started(),
    { branch: "example", text: `${ANSWER} Reach me at ahmad@example.com.` },
    { chat }
  );
  assert.equal(session.step, "review");
  assert.match(session.answer.text, /\[email\]/);
  assert.equal(session.answer.text.includes("ahmad@example.com"), false);
  assert.equal(session.draft.bullet, DRAFT_REPLY.bullet);
});

test("an invented draft is replaced by the person's own sentence", async () => {
  const chat = fakeChat({
    [DRAFT_PROMPT]: { bullet: "Cut cloud spend by 60%", quote: "Cut cloud spend by 60%" }
  });
  const session = await answerSession(ANALYSIS, started(), { branch: "example", text: ANSWER }, { chat });
  assert.equal(session.draft.fallback, true);
  assert.equal(session.draft.grounded, true);
  assert.match(session.draft.bullet, /^Migrated 12 services/);
  assert.equal(session.draft.bullet.includes("60"), false);
});

test("approval rechecks with the same validator and reports the exact change", async () => {
  const chat = fakeChat({
    [RECHECK_PROMPT]: {
      status: "met",
      quote: "Migrated 12 services to managed Kubernetes",
      note: "Direct project evidence."
    }
  });
  const session = await approveSession(ANALYSIS, reviewed(), { approved: true }, { chat });
  assert.equal(session.step, "done");
  assert.equal(session.approved.edited, false);
  assert.equal(session.recheck.certainty, "exact");
  assert.equal(session.recheck.from, "missing");
  assert.equal(session.recheck.to, "met");
  assert.equal(session.recheck.changed, true);
  assert.equal(session.recheck.score.before, 34);
  assert.equal(session.recheck.score.after, 55);
  assert.equal(session.recheck.quote, "Migrated 12 services to managed Kubernetes");
});

test("a quote the validator cannot find becomes uncertainty, not a score", async () => {
  const chat = fakeChat({
    [RECHECK_PROMPT]: { status: "met", quote: "Led a 40-node cluster migration", note: "Looks strong." }
  });
  const session = await approveSession(ANALYSIS, reviewed(), { approved: true }, { chat });
  assert.equal(session.step, "done");
  assert.equal(session.recheck.certainty, "uncertain");
  assert.equal(session.recheck.from, "missing");
  assert.equal(session.recheck.to, "missing");
  assert.equal(session.recheck.changed, false);
  assert.equal(session.recheck.score.before, session.recheck.score.after);
  assert.match(session.recheck.note, /evidence not found/);
});

test("an edited bullet cannot add a number the answer does not contain", async () => {
  const chat = fakeChat({ [RECHECK_PROMPT]: { status: "met", quote: "Migrated 12 services" } });
  await assert.rejects(
    () => approveSession(ANALYSIS, reviewed(), { approved: true, text: "Migrated 12 services and cut spend by 60%" }, { chat }),
    (err) => err instanceof CoachError && /60/.test(err.message)
  );
});

test("rejecting returns to an answerable step", async () => {
  const chat = fakeChat({ [DRAFT_PROMPT]: DRAFT_REPLY });
  const rejected = await approveSession(ANALYSIS, reviewed(), { approved: false });
  assert.equal(rejected.step, "rejected");
  const again = await answerSession(ANALYSIS, rejected, { branch: "example", text: ANSWER }, { chat });
  assert.equal(again.step, "review");
});

test("stop and resume flip the paused flag without losing the step", () => {
  const paused = stopSession(started(), true);
  assert.equal(paused.paused, true);
  assert.equal(paused.step, "question");
  assert.equal(stopSession(paused, false).paused, false);
});

test("a session round trips through disk and keeps no contact details or resume", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rga-coach-"));
  try {
    const chat = fakeChat({ [DRAFT_PROMPT]: DRAFT_REPLY });
    const session = await answerSession(
      ANALYSIS,
      started(),
      { branch: "example", text: `${ANSWER} ahmad@example.com` },
      { chat }
    );
    await saveCoachSession(session, dir);
    const saved = await readCoachSession(RUN, dir);
    assert.deepEqual(saved, session);
    const raw = await fs.readFile(path.join(dir, `${RUN}.json`), "utf8");
    assert.equal(raw.includes("ahmad@example.com"), false);
    assert.equal(raw.includes("AHMAD IRFAN"), false);
    assert.equal(raw.includes("RESUME"), false);
    await assert.rejects(() => saveCoachSession({ ...session, runId: "../escape" }, dir), CoachError);
    assert.equal(await readCoachSession("../../etc/passwd", dir), null);
    assert.equal(await readCoachSession("nope", dir), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
