import { clampImportance, fitFromRequirements } from "./score.mjs";
import { resolveResources, skillAliases } from "./courses.mjs";
import { classifyRequirement, needsCourse } from "./classify.mjs";

export class ModelError extends Error {}

const STATUSES = new Set(["met", "partial", "missing"]);

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function short(value, max = 120) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function tokensOf(value) {
  return norm(value).split(" ").filter((t) => t.length >= 4 && !STOP.has(t));
}

const STOP = new Set([
  "with", "that", "this", "from", "have", "will", "your", "their", "them",
  "they", "must", "should", "able", "work", "working", "role", "team", "years",
  "experience", "including", "using", "strong", "good", "plus", "nice", "and",
  "the", "for", "you", "our", "are", "who", "can", "not", "all", "any"
]);

export function normalizeModelOutput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelError("The model did not return a JSON object.");
  }
  const incoming = Array.isArray(raw.requirements) ? raw.requirements : [];
  if (incoming.length === 0) throw new ModelError("The model returned no requirements.");

  const seen = new Set();
  const requirements = [];
  for (const item of incoming.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const text = short(item.text || item.requirement, 240);
    if (text.length < 3) continue;
    const key = norm(text);
    if (seen.has(key)) continue;
    seen.add(key);
    const skill = short(item.skill || text.split(/[:(,;]/)[0], 60) || text.slice(0, 60);
    const textNorm = norm(text);
    const labelTokens = tokensOf(skill);
    const supported = labelTokens.length === 0 ? textNorm.includes(norm(skill)) : labelTokens.some((token) => textNorm.includes(token));
    const status = STATUSES.has(item.status) ? item.status : "missing";
    requirements.push({
      id: `r${requirements.length + 1}`,
      text,
      skill: supported ? skill : short(text, 60),
      kind: classifyRequirement(text),
      importance: clampImportance(item.importance),
      status,
      evidence: short(item.evidence, 300),
      note: short(item.note, 200)
    });
    if (requirements.length >= 25) break;
  }
  if (requirements.length === 0) throw new ModelError("Every requirement the model returned was unusable.");

  const strengths = (Array.isArray(raw.strengths) ? raw.strengths : [])
    .map((s) => ({ skill: short(s?.skill, 60), evidence: short(s?.evidence, 240) }))
    .filter((s) => s.skill)
    .slice(0, 8);

  return {
    role_title: short(raw.role_title, 120),
    company: short(raw.company, 120),
    requirements,
    strengths,
    summary: short(raw.summary, 600)
  };
}

function evidenceInResume(evidence, resumeNorm) {
  const needle = norm(evidence);
  return Boolean(needle) && resumeNorm.includes(needle);
}

export function validateStrengths(strengths, resumeText) {
  const resumeNorm = norm(resumeText);
  return (Array.isArray(strengths) ? strengths : []).filter(
    (strength) => strength.skill && evidenceInResume(strength.evidence, resumeNorm)
  );
}

function containsWord(haystack, needle) {
  if (!needle) return false;
  if (needle.length >= 4) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^| )${escaped}( |$)`).test(haystack);
}

function wordsOf(value) {
  return norm(value).split(" ").filter(Boolean);
}

function mentions(evidenceNorm, term) {
  const needle = norm(term);
  if (!needle || !evidenceNorm) return false;
  const words = evidenceNorm.split(" ");
  if (/^[a-z0-9]+$/.test(needle)) return words.includes(needle);
  return words.some((word) => word.includes(needle));
}

// A "met" claim needs a quote that actually names the skill or its own wording.
// Short skills such as SQL or Go count too, and known aliases (k8s, EKS, Postgres).
function evidenceSupportsRequirement(req) {
  const evidence = norm(req.evidence);
  if (!evidence) return false;
  const skillWords = wordsOf(req.skill).filter((word) => word.length >= 2 && !STOP.has(word));
  const aliases = skillAliases(req.skill).flatMap((alias) => wordsOf(alias)).filter((word) => word.length >= 2);
  const textWords = wordsOf(req.text).filter((word) => word.length >= 4 && !STOP.has(word));
  const terms = [...new Set([...skillWords, ...aliases, ...textWords])];
  if (terms.length === 0) return true;
  return terms.some((term) => mentions(evidence, term));
}

// Deterministic guardrail: the model's claim of "met" is worth nothing until a
// quote from the resume backs it. No score, no gap list, no link is trusted here.
export function validateRequirements(requirements, { resumeText, jobText }) {
  const resumeNorm = norm(resumeText);
  const jobNorm = norm(jobText);
  const jobTokens = new Set(tokensOf(jobText));
  const notes = [];
  const kept = [];

  for (const req of requirements) {
    const reqTokens = tokensOf(req.text);
    const overlap = reqTokens.filter((t) => jobTokens.has(t));
    if (jobNorm) {
      // Short skills such as "AWS" or "C#" produce no long tokens, so they are
      // grounded by a direct substring match instead of bypassing the check.
      const grounded = reqTokens.length === 0
        ? containsWord(` ${jobNorm} `, norm(req.skill))
        : overlap.length > 0;
      if (!grounded) {
        notes.push(`dropped requirement with no basis in the job text: ${req.skill}`);
        continue;
      }
    }
    let status = req.status;
    if (status !== "missing" && !evidenceInResume(req.evidence, resumeNorm)) {
      notes.push(`${req.skill}: evidence not found in resume, downgraded from ${status} to missing`);
      status = "missing";
      req.evidence = "";
    }
    // Only a real posting analysis gets the skill-support check: the coach
    // helpers call this with an empty jobText to check quote grounding alone.
    if (status === "met" && jobNorm && !evidenceSupportsRequirement(req)) {
      notes.push(`${req.skill}: evidence does not name the skill, downgraded from met to partial`);
      status = "partial";
    }
    kept.push({ ...req, status });
  }

  if (kept.length === 0) throw new ModelError("No requirement survived validation against the job text.");
  return { requirements: kept, notes };
}

export function applyCorrections(requirements, corrections, resumeText) {
  const resumeNorm = norm(resumeText);
  const byId = new Map(requirements.map((r) => [r.id, r]));
  let applied = 0;
  for (const correction of Array.isArray(corrections) ? corrections : []) {
    const req = byId.get(String(correction?.id || ""));
    if (!req) continue;
    const next = correction.status;
    if (!STATUSES.has(next)) continue;
    if (next === req.status) continue;
    const upgrade = rank(next) > rank(req.status);
    if (upgrade && !evidenceInResume(correction.evidence, resumeNorm)) continue;
    req.status = next;
    if (next === "missing") req.evidence = "";
    else if (correction.evidence) req.evidence = short(correction.evidence, 300);
    if (correction.reason) req.note = short(correction.reason, 200);
    applied += 1;
  }
  return { applied };
}

function rank(status) {
  return status === "met" ? 2 : status === "partial" ? 1 : 0;
}

export function dedupeBySkill(requirements) {
  const best = new Map();
  for (const req of requirements) {
    const key = `${req.kind}|${norm(req.skill) || norm(req.text)}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, { ...req });
      continue;
    }
    const winner = rank(req.status) > rank(prev.status) ? { ...req } : prev;
    winner.importance = Math.max(prev.importance, req.importance);
    winner.id = prev.id;
    best.set(key, winner);
  }
  return [...best.values()].map((req, index) => ({ ...req, id: `r${index + 1}` }));
}

export function buildPlan(gaps) {
  const skills = gaps.filter((gap) => gap.kind === "skill");
  const conditions = gaps.filter((gap) => gap.kind !== "skill");
  const conditionActions = conditions.slice(0, 3).map((gap) =>
    gap.kind === "logistics"
      ? `State "${gap.skill}" explicitly in the resume header`
      : `Make the ${gap.skill} requirement explicit with a dated example`
  );

  if (!gaps.length) {
    return [
      {
        week: 1,
        focus: "Interview preparation",
        actions: [
          "Prepare three STAR stories for the requirements you already meet",
          "Re-read the posting and list the two skills you would discuss first"
        ]
      }
    ];
  }

  if (!skills.length) {
    return [
      {
        week: 1,
        focus: "Close the non-skill requirements",
        actions: conditionActions.length ? conditionActions : ["Add the missing conditions to the resume header"]
      },
      {
        week: 2,
        focus: "Re-run the analysis",
        actions: ["Fix the resume, then analyse the same posting again and compare the score"]
      }
    ];
  }

  const ordered = [...skills].sort((a, b) => b.importance - a.importance).slice(0, 4);
  const week1 = ordered.slice(0, 2);
  const week2 = ordered.slice(2);
  const plan = [
    {
      week: 1,
      focus: `Close the highest-weight gaps: ${week1.map((g) => g.skill).join(", ")}`,
      actions: [
        ...week1.flatMap((g) => [
          g.resources.length
            ? `Choose a listed ${g.skill} course and practise one technique from it`
            : `Find a vendor training or certification for ${g.skill} and note the provider`,
          `Build one small ${g.skill} exercise and describe the result in two resume bullets`
        ]),
        ...conditionActions
      ]
    }
  ];
  if (week2.length) {
    plan.push({
      week: 2,
      focus: `Extend coverage: ${week2.map((g) => g.skill).join(", ")}`,
      actions: [
        ...week2.map((g) => (g.resources.length ? `Start the ${g.skill} course and finish the first module` : `Shortlist one ${g.skill} course and start it`)),
        "Update the resume with the new project before you apply"
      ]
    });
  } else {
    plan.push({
      week: 2,
      focus: "Prove the new skills",
      actions: [
        "Ship the exercise as a small public project and link it",
        "Re-run this analysis against the same posting and compare the score"
      ]
    });
  }
  return plan;
}

const PROMISE = /(guarantee[ds]?|job offer|will (?:get|land|be hired|pass)|perfect fit|100\s?%)/i;

function cleanSummary(summary, fallback) {
  const raw = String(summary || "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[`*_~]+/g, " ")
    .replace(/(^|\s)#{1,6}\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const text = raw
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^(?:[-*•]+|\d+[.)])\s*/, "").trim())
    .filter((sentence) => sentence && !PROMISE.test(sentence))
    .slice(0, 3)
    .join(" ");
  if (!text) return { text: fallback, source: "computed" };
  return {
    text: text.length > 600 ? `${text.slice(0, 597).trimEnd()}...` : text,
    source: "model"
  };
}

export function sanitizeSummary(summary, fallback) {
  return cleanSummary(summary, fallback).text;
}

function computedSummary(fit, criteria, gaps) {
  const base = `You meet ${fit.met} of ${criteria.length} skill requirements.`;
  if (!criteria.length) return `${base} Review the must-haves for conditions the resume should state.`;
  const names = gaps.slice(0, 2).map((gap) => gap.skill);
  if (!names.length) return `${base} Lead with your strongest examples and keep them ready for the interview.`;
  if (fit.score >= 60) return `${base} Lead with what you can prove, then show how you would close ${names.join(" and ")}.`;
  return `${base} Start with ${names.join(" and ")}, then back the rest with real examples.`;
}

export function composeAnalysis(input) {
  const { requirements, strengths, summary, job, resume, model, elapsedMs, harness } = input;
  const criteria = requirements.filter((r) => r.kind === "skill");
  const conditions = requirements.filter((r) => r.kind !== "skill");
  const fit = fitFromRequirements(criteria);
  const gaps = criteria
    .filter((r) => r.status !== "met")
    .map((r) => ({
      skill: r.skill,
      importance: r.importance,
      status: r.status,
      kind: r.kind,
      why: r.status === "partial" ? "Partially covered, needs stronger evidence" : "Not found in the resume",
      requirement: r.text,
      resources: resolveResources(r.skill)
    }))
    .sort((a, b) => b.importance - a.importance);

  const fallbackSummary = computedSummary(fit, criteria, gaps);
  const cleaned = cleanSummary(summary, fallbackSummary);
  const harnessOut = harness && typeof harness === "object" ? { ...harness, summarySource: cleaned.source } : harness;
  if (cleaned.source === "computed" && String(summary || "").trim() && Array.isArray(harnessOut.notes)) {
    harnessOut.notes = [...harnessOut.notes, "summary replaced by computed text after the style check"];
  }

  return {
    version: 1,
    id: input.id,
    createdAt: new Date().toISOString(),
    model,
    elapsedMs,
    job,
    resume,
    fit,
    requirements,
    conditions,
    gaps,
    strengths,
    summary: cleaned.text,
    plan: buildPlan(gaps),
    harness: harnessOut
  };
}
