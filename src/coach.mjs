import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chatJSON } from "./llm.mjs";
import { redact } from "./redact.mjs";
import { validateRequirements } from "./report.mjs";
import { fitFromRequirements } from "./score.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const COACH_DIR = path.join(ROOT, "data", "coach");
const RUN_ID = /^r_[a-f0-9]{8,32}$/;
const STATUS_RANK = { missing: 0, partial: 1, met: 2 };
const MAX_ANSWER = 4000;
const MAX_BULLET = 400;

export class CoachError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "CoachError";
    this.status = status;
  }
}

export const QUESTION_PROMPT = `You help one person strengthen one resume bullet for one job requirement.

You receive the requirement, the current status and any adjacent resume evidence. Ask exactly ONE question that would surface a concrete example: what they did, the scale, the tools, and the result.

Output ONE JSON object: { "question": "one question" }

Rules:
- At most 25 words. One question mark. No advice, no rewrite, no bullet.
- Ask for work they personally did, not for a hypothetical or an opinion.
- Do not repeat the whole resume back. Never output a URL.`;

export const DRAFT_PROMPT = `You rewrite one true example into one resume bullet.

You receive a job requirement and the person's own description of what they did. Output ONE JSON object:
{ "bullet": "one past-tense resume bullet", "quote": "verbatim phrase copied from their description" }

Rules:
- Use only facts in their description. Never add a number, employer, tool, date or outcome they did not state.
- One line, at most 30 words, starts with a past-tense verb.
- "quote" must be copied exactly from their description and must carry the fact the bullet rests on.
- No first person, no adjectives that grade the work, no URL.`;

export const RECHECK_PROMPT = `You check whether one approved resume bullet supports one job requirement.

You receive the requirement, its status before this edit, and the approved bullet. Output ONE JSON object:
{ "status": "met", "quote": "verbatim phrase from the approved bullet", "note": "one short reason" }

Rules:
- "met" only when the bullet states direct experience with the requirement. "partial" for adjacent or weaker evidence. "missing" when the bullet does not support it.
- "quote" must be copied exactly from the approved bullet. Never invent evidence.
- Never output a score, a percentage, a URL or advice. The score is computed in code.`;

function iso() {
  return new Date().toISOString();
}

function clip(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) : text;
}

function oneLine(value, max) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return clip(text.replace(/^["'“”]+|["'“”]+$/g, "").trim(), max);
}

export function pickMaterialGap(analysis) {
  const candidates = (analysis?.gaps || [])
    .filter((gap) => gap.kind === "skill" && gap.status !== "met")
    .map((gap, index) => ({ gap, index }));
  if (!candidates.length) return null;
  candidates.sort(
    (a, b) =>
      b.gap.importance - a.gap.importance ||
      STATUS_RANK[a.gap.status] - STATUS_RANK[b.gap.status] ||
      a.index - b.index
  );
  return candidates[0].gap;
}

function requirementOf(analysis, gap) {
  const requirements = analysis?.requirements || [];
  return (
    requirements.find((req) => gap.id && req.id === gap.id) ||
    requirements.find((req) => req.text === gap.requirement && req.skill === gap.skill) ||
    requirements.find((req) => req.skill === gap.skill) ||
    null
  );
}

function snapshotGap(analysis, gap) {
  const req = requirementOf(analysis, gap);
  return {
    id: req?.id || "",
    skill: gap.skill,
    requirement: gap.requirement || req?.text || gap.skill,
    importance: Number(gap.importance) || req?.importance || 3,
    status: req?.status || gap.status,
    kind: "skill"
  };
}

function candidateRequirement(session, status, evidence) {
  return {
    id: "coach",
    text: session.gap.requirement,
    skill: session.gap.skill,
    kind: "skill",
    importance: session.gap.importance,
    status,
    evidence: String(evidence || "")
  };
}

// Same guardrail the analysis uses: a claimed quote is worth nothing until the
// text it points at actually contains it.
function grounds(quote, corpus) {
  if (!String(quote || "").trim()) return false;
  try {
    const checked = validateRequirements(
      [{ id: "coach", text: "coach evidence", skill: "coach", kind: "skill", importance: 3, status: "met", evidence: quote }],
      { resumeText: corpus, jobText: "" }
    );
    return checked.requirements[0]?.status === "met";
  } catch {
    return false;
  }
}

function numbersIn(text) {
  return new Set(String(text || "").match(/\d+(?:[.,]\d+)?/g) || []);
}

function newNumbers(proposed, allowed) {
  const seen = numbersIn(allowed);
  return [...numbersIn(proposed)].filter((value) => !seen.has(value));
}

function fallbackBullet(answerText) {
  const first = String(answerText).split(/(?<=[.!?])\s+/)[0] || String(answerText);
  const stripped = first
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:i|we)\s+(?:have\s+|had\s+|also\s+|really\s+)?/i, "")
    .replace(/[.]+$/, "");
  const line = stripped.charAt(0).toUpperCase() + stripped.slice(1);
  return clip(line, 220);
}

function cleanQuestion(value) {
  const text = oneLine(value, 400);
  if (!text || text.length > 240) return "";
  return text.endsWith("?") ? text : `${text}?`;
}

function fallbackQuestion(skill) {
  return `What did you do with ${skill}, and what changed because of it?`;
}

export async function askQuestion({ analysis, gap, chat = chatJSON }) {
  const fallback = fallbackQuestion(gap.skill);
  const req = requirementOf(analysis, gap);
  const evidence = clip(redact(req?.evidence || ""), 300);
  try {
    const res = await chat({
      system: QUESTION_PROMPT,
      user: [
        `JOB: ${oneLine(analysis?.job?.title || "the role", 120)}`,
        `SKILL: ${oneLine(gap.skill, 60)}`,
        `REQUIREMENT: ${oneLine(redact(gap.requirement || gap.skill), 300)}`,
        `CURRENT STATUS: ${gap.status}`,
        `ADJACENT RESUME EVIDENCE: ${evidence || "none"}`
      ].join("\n"),
      temperature: 0.4
    });
    const question = cleanQuestion(res?.data?.question);
    return { question: question || fallback, source: question ? "model" : "fallback" };
  } catch {
    return { question: fallback, source: "fallback" };
  }
}

async function draftBullet({ analysis, session, answerText, chat }) {
  let candidate = null;
  try {
    const res = await chat({
      system: DRAFT_PROMPT,
      user: [
        `JOB: ${oneLine(analysis?.job?.title || "the role", 120)}`,
        `REQUIREMENT: ${oneLine(redact(session.gap.requirement), 300)}`,
        `SKILL: ${oneLine(session.gap.skill, 60)}`,
        `WHAT THEY DID:\n"""\n${answerText}\n"""`
      ].join("\n"),
      temperature: 0.2
    });
    candidate = {
      bullet: oneLine(res?.data?.bullet, 240),
      quote: String(res?.data?.quote || "")
    };
  } catch {
    candidate = null;
  }

  if (candidate?.bullet && grounds(candidate.quote, answerText) && newNumbers(candidate.bullet, answerText).length === 0) {
    return { bullet: candidate.bullet, quote: candidate.quote, grounded: true, fallback: false, note: "" };
  }
  const bullet = fallbackBullet(answerText);
  return {
    bullet,
    quote: bullet,
    grounded: true,
    fallback: true,
    note: "The drafted bullet added detail that is not in your answer, so your own sentence is used."
  };
}

export async function startSession(analysis, { chat = chatJSON } = {}) {
  const gap = pickMaterialGap(analysis);
  if (!gap) return null;
  const asked = await askQuestion({ analysis, gap, chat });
  const now = iso();
  return {
    version: 1,
    runId: analysis.id,
    step: "question",
    paused: false,
    gap: snapshotGap(analysis, gap),
    question: asked.question,
    questionSource: asked.source,
    answer: null,
    draft: null,
    approved: null,
    recheck: null,
    createdAt: now,
    updatedAt: now
  };
}

export async function nextSession(analysis, session, options) {
  if (!["done", "none"].includes(session?.step)) throw new CoachError("Finish this question first.", 409);
  const history = [...(session.history || []), {
    gap: session.gap, approved: session.approved, recheck: session.recheck
  }];
  const seen = new Set(history.map(entry => entry.gap.skill));
  const gaps = analysis.gaps.filter(gap => !seen.has(gap.skill) && gap.importance >= 3);
  const next = await startSession({ ...analysis, gaps }, options);
  if (!next) return { ...session, finished: true };
  return { ...next, history, createdAt: session.createdAt };
}

export async function answerSession(analysis, session, input, { chat = chatJSON } = {}) {
  if (!session || !["question", "rejected", "none"].includes(session.step)) {
    throw new CoachError("This session is not waiting for an answer.", 409);
  }
  const now = iso();
  if (input?.branch === "none") {
    return {
      ...session,
      step: "none",
      paused: false,
      answer: { branch: "none", text: "", at: now },
      draft: null,
      approved: null,
      recheck: null,
      updatedAt: now
    };
  }
  const text = redact(String(input?.text || "")).trim();
  if (text.length < 20) throw new CoachError("Describe the work in at least a few words, or choose the no-example path.");
  if (text.length > MAX_ANSWER) throw new CoachError("That answer is too long. Keep it under 4000 characters.", 413);
  const draft = await draftBullet({ analysis, session, answerText: text, chat });
  return {
    ...session,
    step: "review",
    paused: false,
    answer: { branch: "example", text, at: now },
    draft,
    approved: null,
    recheck: null,
    updatedAt: now
  };
}

async function recheck({ analysis, session, approvedText, chat }) {
  const requirements = (analysis.requirements || []).map(req => {
    const previous = session.history?.find(entry => entry.gap.skill === req.skill && entry.recheck?.changed);
    return previous ? { ...req, status: previous.recheck.to } : req;
  });
  const before = session.gap.status;
  const beforeScore = fitFromRequirements(requirements).score;

  const uncertain = (note) => ({
    certainty: "uncertain",
    from: before,
    to: before,
    changed: false,
    quote: "",
    note,
    score: { before: beforeScore, after: beforeScore }
  });

  let verdict = null;
  try {
    const res = await chat({
      system: RECHECK_PROMPT,
      user: [
        `REQUIREMENT: ${oneLine(redact(session.gap.requirement), 300)}`,
        `SKILL: ${oneLine(session.gap.skill, 60)}`,
        `STATUS BEFORE: ${before}`,
        `APPROVED BULLET:\n"""\n${approvedText}\n"""`
      ].join("\n"),
      temperature: 0
    });
    verdict = {
      status: String(res?.data?.status || ""),
      quote: String(res?.data?.quote || ""),
      note: oneLine(res?.data?.note, 200)
    };
  } catch {
    return uncertain("The checker did not answer, so the score is unchanged.");
  }
  if (!["met", "partial", "missing"].includes(verdict.status)) {
    return uncertain("The checker returned no usable status, so the score is unchanged.");
  }

  const checked = validateRequirements([candidateRequirement(session, verdict.status, verdict.quote)], {
    resumeText: approvedText,
    jobText: ""
  });
  const to = checked.requirements[0]?.status || "missing";
  if (to === "missing") {
    return uncertain(checked.notes[0] || "The checker could not find its quote in the approved bullet.");
  }
  if (STATUS_RANK[to] <= STATUS_RANK[before]) {
    return {
      certainty: "exact",
      from: before,
      to: before,
      changed: false,
      quote: "",
      note: verdict.note || "The approved evidence does not strengthen this requirement yet.",
      score: { before: beforeScore, after: beforeScore }
    };
  }

  const reqId = session.gap.id;
  const next = requirements.map((req) =>
    (reqId && req.id === reqId) || (!reqId && req.skill === session.gap.skill)
      ? { ...req, status: to, evidence: approvedText }
      : req
  );
  return {
    certainty: "exact",
    from: before,
    to,
    changed: true,
    quote: checked.requirements[0].evidence || verdict.quote,
    note: verdict.note || "The approved evidence supports this requirement.",
    score: { before: beforeScore, after: fitFromRequirements(next).score }
  };
}

export async function approveSession(analysis, session, input, { chat = chatJSON } = {}) {
  if (!session || session.step !== "review") {
    throw new CoachError("Nothing is waiting for approval.", 409);
  }
  const now = iso();
  if (input?.approved !== true) {
    return { ...session, step: "rejected", paused: false, approved: null, recheck: null, updatedAt: now };
  }
  const text = redact(String(input?.text || session.draft?.bullet || "")).trim();
  if (!text) throw new CoachError("The approved bullet is empty.");
  if (text.length > MAX_BULLET) throw new CoachError("Keep the approved bullet under 400 characters.", 413);
  const added = newNumbers(text, session.answer?.text || "");
  if (added.length) {
    throw new CoachError(`The bullet adds a number that is not in your answer (${added.join(", ")}).`);
  }
  const result = await recheck({ analysis, session, approvedText: text, chat });
  return {
    ...session,
    step: "done",
    paused: false,
    approved: { text, edited: text !== session.draft?.bullet, at: now },
    recheck: result,
    updatedAt: now
  };
}

export function stopSession(session, paused = true) {
  return session ? { ...session, paused: Boolean(paused), updatedAt: iso() } : session;
}

export async function saveCoachSession(session, dir = COACH_DIR) {
  if (!RUN_ID.test(String(session?.runId || ""))) throw new CoachError("That run id is not valid.");
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${session.runId}.json`);
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(session, null, 2)}\n`, "utf8");
  await fs.rename(tmp, target);
  return target;
}

export async function readCoachSession(runId, dir = COACH_DIR) {
  if (!RUN_ID.test(String(runId || ""))) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(dir, `${runId}.json`), "utf8"));
  } catch {
    return null;
  }
}
