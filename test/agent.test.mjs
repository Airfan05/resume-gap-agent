import test from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../src/agent.mjs";
import { CRITIC_PROMPT } from "../src/prompts.mjs";

const RESUME = "Backend engineer. Built REST APIs in Node.js. Migrated services to Docker.";
const JOB = {
  text: "We need Node.js, Docker, Kubernetes and Terraform experience. Strong SQL required. Platform team.",
  title: "Platform Engineer",
  company: "Northwind",
  url: "",
  source: "pasted"
};

const VALID = {
  role_title: "Platform Engineer",
  company: "Northwind",
  requirements: [
    { text: "Node.js APIs", skill: "Node.js", importance: 5, status: "met", evidence: "Built REST APIs in Node.js" },
    { text: "Docker containers", skill: "Docker", importance: 4, status: "met", evidence: "Migrated services to Docker" },
    { text: "Kubernetes in production", skill: "Kubernetes", importance: 4, status: "missing", evidence: "" },
    { text: "Terraform infrastructure", skill: "Terraform", importance: 3, status: "missing", evidence: "" },
    { text: "Strong SQL", skill: "SQL", importance: 3, status: "missing", evidence: "" }
  ],
  strengths: [{ skill: "Node.js", evidence: "Built REST APIs in Node.js" }],
  summary: "Backend fit. Platform side is missing."
};

test("an unusable first reply is retried once and the retry is recorded", async () => {
  const calls = [];
  let proposes = 0;
  const chat = async (options) => {
    calls.push(options.system === CRITIC_PROMPT ? "critic" : "propose");
    if (options.system === CRITIC_PROMPT) return { data: { corrections: [] }, model: "fake" };
    proposes += 1;
    if (proposes === 1) return { data: { requirements: [] }, model: "fake" };
    return { data: VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.deepEqual(calls, ["propose", "propose", "critic"]);
  assert.equal(analysis.harness.passes, 3);
  assert.match(analysis.harness.notes.join(" "), /retried after schema failure/);
  assert.equal(analysis.requirements.length, 5);
  assert.equal(analysis.model, "fake");
});

test("a thin reply is retried once for coverage", async () => {
  let proposes = 0;
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) return { data: { corrections: [] }, model: "fake" };
    proposes += 1;
    if (proposes === 1) return { data: { ...VALID, requirements: VALID.requirements.slice(0, 2) }, model: "fake" };
    return { data: VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.equal(proposes, 2);
  assert.equal(analysis.requirements.length, 5);
  assert.equal(analysis.harness.passes, 3);
  assert.match(analysis.harness.notes.join(" "), /retried for coverage/);
});

test("a failed critic still returns a report and says so", async () => {
  let proposes = 0;
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) throw new Error("critic unavailable");
    proposes += 1;
    return { data: VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.equal(proposes, 1);
  assert.equal(analysis.harness.passes, 1);
  assert.match(analysis.harness.notes.join(" "), /critic pass skipped/);
  assert.ok(analysis.gaps.length > 0);
});

test("the same skill twice is merged before scoring", async () => {
  const duplicated = {
    ...VALID,
    requirements: [
      ...VALID.requirements,
      { text: "Kubernetes operators", skill: "kubernetes", importance: 3, status: "missing", evidence: "" }
    ]
  };
  const chat = async (options) => ({
    data: options.system === CRITIC_PROMPT ? { corrections: [] } : duplicated,
    model: "fake"
  });

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.equal(analysis.requirements.length, 5);
  assert.equal(analysis.harness.deduped, 1);
  const kube = analysis.requirements.find((r) => /kubernetes/i.test(r.skill));
  assert.equal(kube.importance, 4);
});

test("validator feedback triggers one repair pass", async () => {
  const invented = {
    ...VALID,
    requirements: [
      ...VALID.requirements,
      { text: "COBOL mainframes", skill: "COBOL", importance: 3, status: "missing", evidence: "" }
    ]
  };
  let proposes = 0;
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) return { data: { corrections: [] }, model: "fake" };
    proposes += 1;
    return { data: proposes === 1 ? invented : VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.equal(proposes, 2);
  assert.equal(analysis.requirements.length, 5);
  assert.match(analysis.harness.notes.join(" "), /repair pass/);
  assert.equal(analysis.harness.passes, 3);
});

test("a missing summary gets a computed one", async () => {
  const noSummary = { ...VALID, summary: "" };
  const chat = async (options) => ({
    data: options.system === CRITIC_PROMPT ? { corrections: [] } : noSummary,
    model: "fake"
  });
  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });
  assert.match(analysis.summary, /2 of 5 skill requirements/);
});

test("a met verdict with unrelated evidence is downgraded and triggers repair", async () => {
  const unrelated = {
    ...VALID,
    requirements: VALID.requirements.map((req) =>
      req.skill === "Docker" ? { ...req, status: "met", evidence: "Built REST APIs in Node.js" } : req
    )
  };
  let proposes = 0;
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) return { data: { corrections: [] }, model: "fake" };
    proposes += 1;
    return { data: proposes === 1 ? unrelated : VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  assert.equal(proposes, 2);
  assert.match(analysis.harness.notes.join(" "), /downgraded from met to partial/);
  assert.match(analysis.harness.notes.join(" "), /repair pass/);
  const docker = analysis.requirements.find((r) => r.skill === "Docker");
  assert.equal(docker.status, "met");
  assert.equal(docker.evidence, "Migrated services to Docker");
});

test("a critic upgrade with unrelated evidence cannot become met", async () => {
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) {
      return {
        data: { corrections: [{ id: "r3", status: "met", evidence: "Built REST APIs in Node.js", reason: "claims Kubernetes" }] },
        model: "fake"
      };
    }
    return { data: VALID, model: "fake" };
  };

  const analysis = await analyze({ resumeText: RESUME, resumeName: "cv.txt", job: JOB }, { chat });

  const kube = analysis.requirements.find((r) => r.skill === "Kubernetes");
  assert.equal(kube.status, "partial");
  assert.equal(analysis.harness.corrections, 1);
  assert.match(analysis.harness.notes.join(" "), /Kubernetes: evidence does not name the skill/);
});

test("evidence candidates sent to the critic include an alias line for the skill", async () => {
  const resume = "Backend engineer. Built REST APIs in Node.js.\nMigrated services to Docker.\nRan EKS clusters for the payments team.";
  let criticPrompt = "";
  const chat = async (options) => {
    if (options.system === CRITIC_PROMPT) {
      criticPrompt = options.user;
      return { data: { corrections: [] }, model: "fake" };
    }
    return { data: VALID, model: "fake" };
  };

  await analyze({ resumeText: resume, resumeName: "cv.txt", job: JOB }, { chat });

  assert.match(criticPrompt, /Ran EKS clusters for the payments team\./);
});
