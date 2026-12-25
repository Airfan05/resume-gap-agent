import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeModelOutput,
  validateRequirements,
  validateStrengths,
  applyCorrections,
  composeAnalysis,
  dedupeBySkill,
  ModelError
} from "../src/report.mjs";

const RESUME = "Backend engineer. Built REST APIs in Node.js. Migrated services to Docker. Led a team of four.";
const JOB = "We need Node.js, Docker, Kubernetes and Terraform experience. Strong SQL required. Five years of backend work.";

function raw(overrides = {}) {
  return {
    role_title: "Backend Engineer",
    company: "Acme",
    requirements: [
      { text: "Node.js backend development", skill: "Node.js", importance: 5, status: "met", evidence: "Built REST APIs in Node.js" },
      { text: "Docker containerisation", skill: "Docker", importance: 4, status: "met", evidence: "Migrated services to Docker" },
      { text: "Kubernetes orchestration", skill: "Kubernetes", importance: 4, status: "missing", evidence: "" },
      { text: "Terraform infrastructure", skill: "Terraform", importance: 3, status: "missing", evidence: "" },
      { text: "Strong SQL", skill: "SQL", importance: 3, status: "missing", evidence: "" }
    ],
    strengths: [{ skill: "Node.js", evidence: "Built REST APIs in Node.js" }],
    summary: "Close on backend, missing infrastructure.",
    ...overrides
  };
}

test("normalizes and renumbers ids", () => {
  const out = normalizeModelOutput(raw());
  assert.deepEqual(out.requirements.map((r) => r.id), ["r1", "r2", "r3", "r4", "r5"]);
  assert.equal(out.requirements[0].importance, 5);
});

test("rejects empty or malformed model output", () => {
  assert.throws(() => normalizeModelOutput(null), ModelError);
  assert.throws(() => normalizeModelOutput({ requirements: [] }), ModelError);
  assert.throws(() => normalizeModelOutput({ requirements: [{ text: "" }] }), ModelError);
});

test("dedupes requirements and clamps importance", () => {
  const out = normalizeModelOutput({
    requirements: [
      { text: "Docker experience", skill: "Docker", importance: 99, status: "missing" },
      { text: "docker experience", skill: "Docker", importance: 2, status: "missing" }
    ]
  });
  assert.equal(out.requirements.length, 1);
  assert.equal(out.requirements[0].importance, 5);
});

test("downgrades an unverified met claim to missing", () => {
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Kubernetes orchestration", skill: "Kubernetes", importance: 4, status: "met", evidence: "Ran a 40-node Kubernetes cluster" }]
  }).requirements;
  assert.equal(reqs[0].status, "met");
  const { requirements, notes } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  assert.equal(requirements[0].status, "missing");
  assert.equal(requirements[0].evidence, "");
  assert.match(notes[0], /evidence not found/);
});

test("an unverified partial claim earns no credit", () => {
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Kubernetes orchestration", skill: "Kubernetes", importance: 4, status: "partial", evidence: "Some Kubernetes" }]
  }).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  assert.equal(requirements[0].status, "missing");
});

test("short skills are grounded by name", () => {
  const job = `${JOB} AWS and C# are used daily.`;
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "AWS", skill: "AWS", importance: 3, status: "missing" },
      { text: "COBOL", skill: "COBOL", importance: 2, status: "missing" }
    ]
  }).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: job });
  assert.deepEqual(requirements.map((r) => r.skill), ["AWS"]);
});

test("a two-letter skill is not grounded by a longer word", () => {
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "Go", skill: "Go", importance: 3, status: "missing" },
      { text: "Google Analytics", skill: "Google Analytics", importance: 3, status: "missing" }
    ]
  }).requirements;
  const { requirements } = validateRequirements(reqs, {
    resumeText: RESUME,
    jobText: "We use google analytics and sql on the data team."
  });
  assert.deepEqual(requirements.map((r) => r.skill), ["Google Analytics"]);
});

test("a skill label the requirement does not support falls back to the text", () => {
  const out = normalizeModelOutput({
    requirements: [{ text: "Python required", skill: "Kubernetes", importance: 3, status: "missing" }]
  });
  assert.equal(out.requirements[0].skill, "Python required");
});

test("strengths need evidence that is actually in the resume", () => {
  const kept = validateStrengths(
    [
      { skill: "Node.js", evidence: "Built REST APIs in Node.js" },
      { skill: "Kubernetes", evidence: "Ran a 40-node cluster" }
    ],
    RESUME
  );
  assert.deepEqual(kept.map((s) => s.skill), ["Node.js"]);
});

test("duplicates merge only within the same kind", () => {
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "Available from January", skill: "Kubernetes", importance: 2, status: "missing" },
      { text: "Kubernetes in production", skill: "Kubernetes", importance: 4, status: "missing" }
    ]
  }).requirements;
  const merged = dedupeBySkill(reqs);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((r) => r.kind).sort(), ["logistics", "skill"]);
});

test("keeps met with a real quote", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  assert.equal(requirements[0].status, "met");
});

test("drops a requirement with no basis in the job text", () => {
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "Node.js backend development", skill: "Node.js", importance: 3, status: "missing" },
      { text: "Professional scuba diving certification", skill: "Scuba", importance: 2, status: "missing" }
    ]
  }).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  assert.deepEqual(requirements.map((r) => r.skill), ["Node.js"]);
});

test("critic cannot upgrade without evidence, can downgrade freely", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const before = reqs[2].status;
  const noEvidence = applyCorrections(reqs, [{ id: "r3", status: "met", evidence: "Kubernetes at scale" }], RESUME);
  assert.equal(noEvidence.applied, 0);
  assert.equal(reqs[2].status, before);

  const downgrade = applyCorrections(reqs, [{ id: "r1", status: "missing", reason: "not core" }], RESUME);
  assert.equal(downgrade.applied, 1);
  assert.equal(reqs[0].status, "missing");
  assert.equal(reqs[0].evidence, "");
});

test("a validated upgrade stores its evidence", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  assert.equal(reqs[2].status, "missing");
  const result = applyCorrections(reqs, [{ id: "r3", status: "partial", evidence: "Migrated services to Docker" }], RESUME);
  assert.equal(result.applied, 1);
  assert.equal(reqs[2].status, "partial");
  assert.equal(reqs[2].evidence, "Migrated services to Docker");
});

test("compose derives score, gaps and resources; ignores model-supplied links", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  const analysis = composeAnalysis({
    id: "r_test",
    requirements,
    strengths: [],
    summary: "",
    job: { title: "Backend", company: "Acme", url: "", source: "pasted", chars: JOB.length },
    resume: { name: "cv.txt", chars: RESUME.length },
    model: "deepseek-v4.1-flash-1017",
    elapsedMs: 10,
    harness: { passes: 2, corrections: 0, notes: [] }
  });

  assert.equal(analysis.fit.score, 47);
  assert.equal(analysis.gaps.length, 3);
  assert.deepEqual(analysis.gaps.map((g) => g.skill), ["Kubernetes", "Terraform", "SQL"]);
  assert.ok(analysis.gaps.every((g) => g.kind === "skill"));
  assert.ok(analysis.gaps.every((g) => g.resources.length >= 1 && g.resources.length <= 3));
  const urls = analysis.gaps.flatMap((g) => g.resources.map((r) => r.url));
  assert.ok(urls.every((u) => u.startsWith("https://")));
  assert.ok(analysis.plan.length >= 1);
  assert.match(analysis.summary, /2 of 5/);
});

test("logistics requirements stay out of the scored criteria", () => {
  const internshipJob = "Internship duration: starting January, up to 6 months. Kubernetes is expected.";
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "Internship duration: starting January, up to 6 months.", skill: "Internship availability", importance: 5, status: "missing", evidence: "" },
      { text: "Kubernetes in production", skill: "Kubernetes", importance: 4, status: "missing", evidence: "" }
    ]
  }).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: RESUME, jobText: internshipJob });
  const analysis = composeAnalysis({
    id: "r_intern",
    requirements,
    strengths: [],
    summary: "",
    job: { title: "Intern", company: "Acme", url: "", source: "pasted", chars: internshipJob.length },
    resume: { name: "cv.txt", chars: RESUME.length },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.equal(analysis.conditions.length, 1);
  assert.equal(analysis.conditions[0].kind, "logistics");
  assert.ok(analysis.gaps.every((g) => g.kind === "skill"));
  assert.ok(!analysis.gaps.some((g) => /internship/i.test(g.skill)));
  assert.doesNotMatch(JSON.stringify(analysis.plan), /Internship availability/);
  assert.equal(analysis.fit.met + analysis.fit.partial + analysis.fit.missing, 1);
});

test("availability stated in the resume is evidence, and produces no gap", () => {
  const internshipResume = "Ahmad Irfan. Available from January 2027 for up to six months.";
  const internshipJob = "Internship duration: starting January, up to 6 months.";
  const reqs = normalizeModelOutput({
    requirements: [
      { text: "Internship duration: starting January, up to 6 months.", skill: "Internship availability", importance: 5, status: "met", evidence: "Available from January 2027 for up to six months" }
    ]
  }).requirements;
  const { requirements } = validateRequirements(reqs, { resumeText: internshipResume, jobText: internshipJob });
  assert.equal(requirements[0].status, "met");
  const analysis = composeAnalysis({
    id: "r_intern_met",
    requirements,
    strengths: [],
    summary: "",
    job: { title: "Intern", company: "Acme", url: "", source: "pasted", chars: internshipJob.length },
    resume: { name: "cv.txt", chars: internshipResume.length },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.equal(analysis.gaps.length, 0);
  assert.equal(analysis.conditions.length, 1);
  assert.equal(analysis.conditions[0].status, "met");
  assert.doesNotMatch(JSON.stringify(analysis), /courses on Coursera/);
});

test("summary prose is capped and stripped of links", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const analysis = composeAnalysis({
    id: "r_s",
    requirements: reqs,
    strengths: [],
    summary: "You are strong on Node. See https://example.com for more. Third sentence here. Fourth sentence dropped. Fifth dropped.",
    job: { title: "", company: "", url: "", source: "pasted", chars: 10 },
    resume: { name: "cv.txt", chars: 10 },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.doesNotMatch(analysis.summary, /https?:/);
  assert.equal(analysis.summary.split(/(?<=[.!?])\s+/).length, 3);
});

test("empty model summary falls back to a computed one", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const analysis = composeAnalysis({
    id: "r_f",
    requirements: reqs,
    strengths: [],
    summary: "   ",
    job: { title: "", company: "", url: "", source: "pasted", chars: 10 },
    resume: { name: "cv.txt", chars: 10 },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.match(analysis.summary, /2 of 5 skill requirements/);
});

test("plan is generated even with zero gaps", () => {
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Node.js backend development", skill: "Node.js", importance: 3, status: "met", evidence: "Built REST APIs in Node.js" }]
  }).requirements;
  const analysis = composeAnalysis({
    id: "r_x",
    requirements: reqs,
    strengths: [],
    summary: "",
    job: { title: "", company: "", url: "", source: "pasted", chars: 10 },
    resume: { name: "cv.txt", chars: 10 },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 1, corrections: 0, notes: [] }
  });
  assert.equal(analysis.gaps.length, 0);
  assert.equal(analysis.plan[0].focus, "Interview preparation");
});

test("a met claim backed only by unrelated resume work is downgraded to partial", () => {
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Kubernetes orchestration", skill: "Kubernetes", importance: 4, status: "met", evidence: "Built REST APIs in Node.js" }]
  }).requirements;
  const { requirements, notes } = validateRequirements(reqs, { resumeText: RESUME, jobText: JOB });
  assert.equal(requirements[0].status, "partial");
  assert.equal(requirements[0].evidence, "Built REST APIs in Node.js");
  assert.match(notes.join(" "), /Kubernetes: evidence does not name the skill, downgraded from met to partial/);
});

test("a met claim survives when the quote names the skill through an alias", () => {
  const resume = "Platform engineer. Ran workloads on EKS.";
  const job = "We need Kubernetes orchestration for the platform team.";
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Kubernetes orchestration", skill: "Kubernetes", importance: 4, status: "met", evidence: "Ran workloads on EKS" }]
  }).requirements;
  const { requirements, notes } = validateRequirements(reqs, { resumeText: resume, jobText: job });
  assert.equal(requirements[0].status, "met");
  assert.doesNotMatch(notes.join(" "), /does not name/);
});

test("a short skill named in the quote counts as support", () => {
  const job = "Strong SQL required. Node.js and Docker expected.";
  const reqs = normalizeModelOutput({
    requirements: [{ text: "Strong SQL", skill: "SQL", importance: 3, status: "met", evidence: "Built SQL reports for inventory" }]
  }).requirements;
  const { requirements, notes } = validateRequirements(reqs, { resumeText: "Built SQL reports for inventory.", jobText: job });
  assert.equal(requirements[0].status, "met");
  assert.doesNotMatch(notes.join(" "), /does not name/);
});

test("summary style strips markdown and drops hype sentences", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const analysis = composeAnalysis({
    id: "r_style",
    requirements: reqs,
    strengths: [],
    summary: "**You meet 2 of 5 requirements.** This is a guaranteed perfect fit. Start with Kubernetes and Terraform.",
    job: { title: "", company: "", url: "", source: "pasted", chars: 10 },
    resume: { name: "cv.txt", chars: 10 },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.equal(analysis.summary, "You meet 2 of 5 requirements. Start with Kubernetes and Terraform.");
  assert.equal(analysis.harness.summarySource, "model");
});

test("a fully promotional summary falls back to computed prose and says so", () => {
  const reqs = normalizeModelOutput(raw()).requirements;
  const analysis = composeAnalysis({
    id: "r_hype",
    requirements: reqs,
    strengths: [],
    summary: "You are a perfect fit. This is guaranteed to land you the job.",
    job: { title: "", company: "", url: "", source: "pasted", chars: 10 },
    resume: { name: "cv.txt", chars: 10 },
    model: "m",
    elapsedMs: 1,
    harness: { passes: 2, corrections: 0, notes: [] }
  });
  assert.match(analysis.summary, /You meet 2 of 5 skill requirements\. Start with Kubernetes and Terraform/);
  assert.equal(analysis.harness.summarySource, "computed");
  assert.match(analysis.harness.notes.join(" "), /style check/);
});
