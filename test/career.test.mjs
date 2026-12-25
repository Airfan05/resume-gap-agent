import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  diffReports,
  evidenceCandidates,
  hardConditions,
  interviewQuestions,
  readStore,
  requirementKey,
  requirementKind,
  sameRoleGroups,
  scoreOf,
  sharedGaps,
  writeStore
} from "../public/career.js";

function req(over = {}) {
  return {
    id: "r1",
    text: "Kubernetes",
    skill: "Kubernetes",
    kind: "skill",
    importance: 3,
    status: "missing",
    evidence: "",
    ...over
  };
}

function report(over = {}) {
  return {
    id: "r_a",
    createdAt: "2026-12-01T00:00:00.000Z",
    job: { title: "Data Analyst", company: "Acme" },
    fit: { score: 50 },
    requirements: [],
    gaps: [],
    strengths: [],
    plan: [],
    ...over
  };
}

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    }
  };
}

test("requirementKind keeps explicit kinds and recovers old reports", () => {
  assert.equal(requirementKind(req({ kind: "logistics" })), "logistics");
  assert.equal(requirementKind(req({ kind: "education", text: "Anything" })), "education");
  assert.equal(requirementKind(req({ kind: "experience", text: "Anything" })), "experience");
  assert.equal(requirementKind(req({ kind: "skill", text: "3+ years of experience" })), "skill");

  assert.equal(requirementKind({ text: "Available from January 2027" }), "logistics");
  assert.equal(requirementKind({ text: "Internship duration: six months" }), "logistics");
  assert.equal(requirementKind({ text: "Must be based on-site in Kuala Lumpur" }), "logistics");
  assert.equal(requirementKind({ text: "Bachelor's degree in computer science" }), "education");
  assert.equal(requirementKind({ text: "5+ years of experience" }), "experience");
  assert.equal(requirementKind({ text: "Kubernetes and Terraform" }), "skill");
  assert.equal(requirementKind({ requirement: "Valid work authorization" }), "logistics");
});

test("requirementKey matches by kind and skill, never by fuzzy text", () => {
  assert.equal(
    requirementKey(req({ kind: "skill", skill: "Node.js", text: "Node.js APIs" })),
    requirementKey(req({ kind: "skill", skill: "Node.js", text: "Build Node.js services" }))
  );
  assert.notEqual(
    requirementKey(req({ kind: "skill", skill: "Node.js" })),
    requirementKey(req({ kind: "skill", skill: "Node" }))
  );
  assert.notEqual(
    requirementKey(req({ kind: "skill", skill: "AWS" })),
    requirementKey(req({ kind: "logistics", skill: "AWS", text: "AWS office location" }))
  );
  assert.equal(requirementKey({}), "");
});

test("hardConditions quotes explicit non-skill conditions and falls back to gaps", () => {
  const analysis = report({
    requirements: [
      req({ kind: "skill", skill: "Kubernetes", text: "Kubernetes" }),
      req({ kind: "logistics", skill: "Start date", text: "Available from January 2027" }),
      req({ kind: "education", skill: "Degree", text: "Bachelor's degree in computer science" }),
      req({ kind: "experience", skill: "Years", text: "3+ years of experience" }),
      req({ kind: "logistics", skill: "Blank", text: "   " })
    ]
  });
  assert.deepEqual(
    hardConditions(analysis).map((item) => item.text),
    ["Available from January 2027", "Bachelor's degree in computer science", "3+ years of experience"]
  );

  const legacy = report({
    requirements: [],
    gaps: [req({ skill: "Location", kind: "logistics", requirement: "Must be based in Kuala Lumpur" })]
  });
  assert.deepEqual(
    hardConditions(legacy).map((item) => item.requirement),
    ["Must be based in Kuala Lumpur"]
  );
  assert.deepEqual(hardConditions(null), []);
});

test("evidenceCandidates only offers claims that exist in the report", () => {
  const analysis = report({
    requirements: [
      req({ skill: "Kubernetes", status: "met", evidence: "Built a 12-node cluster" }),
      req({ skill: "Terraform", status: "partial", evidence: "Wrote reusable modules" }),
      req({ skill: "Go", status: "missing", evidence: "Should never be offered" }),
      req({ skill: "Start date", kind: "logistics", evidence: "Available from January 2027" }),
      req({ skill: "Short", status: "met", evidence: "tiny" }),
      req({ skill: "Dup", status: "met", evidence: "Built a   12-node cluster" })
    ],
    strengths: [{ skill: "Mentoring", evidence: "Mentored four juniors" }]
  });
  const rows = evidenceCandidates(analysis);
  assert.deepEqual(rows.map((row) => row.text), [
    "Built a 12-node cluster",
    "Wrote reusable modules",
    "Mentored four juniors"
  ]);
  assert.equal(rows[0].skill, "Kubernetes");
  assert.equal(rows[2].source, "strength");
  assert.deepEqual(evidenceCandidates(null), []);
});

test("interviewQuestions quote the résumé claim and skip unsupported requirements", () => {
  const analysis = report({
    requirements: [
      req({ skill: "Kubernetes", status: "met", evidence: "Built a 12-node cluster" }),
      req({ skill: "Terraform", status: "partial", text: "Terraform at scale", evidence: "Wrote reusable modules" }),
      req({ skill: "Go", status: "missing", evidence: "Do not use this" }),
      req({ skill: "Start date", kind: "logistics", evidence: "Available from January 2027" }),
      req({ skill: "Empty", status: "met", evidence: "" })
    ],
    strengths: [
      { skill: "Mentoring", evidence: "Mentored four juniors" },
      { skill: "Kubernetes", evidence: "Built a 12-node cluster" }
    ]
  });
  const questions = interviewQuestions(analysis);
  assert.equal(questions.length, 3);
  assert.match(questions[0].prompt, /“Built a 12-node cluster”/);
  assert.match(questions[0].prompt, /measured the result/);
  assert.match(questions[1].prompt, /“Wrote reusable modules”/);
  assert.match(questions[1].prompt, /“Terraform at scale”/);
  assert.equal(questions[2].skill, "Mentoring");
  assert.equal(questions[2].status, "strength");
  assert.equal(new Set(questions.map((item) => item.key)).size, 3);
  assert.equal(questions.some((item) => item.prompt.includes("Available from January")), false);

  const many = report({
    requirements: Array.from({ length: 8 }, (_, index) =>
      req({ id: `r${index}`, skill: `Skill ${index}`, status: "met", evidence: `Shipped project number ${index}` })
    )
  });
  assert.equal(interviewQuestions(many).length, 6);
});

test("sharedGaps reports common gaps with the strongest weight and safe resources", () => {
  const first = report({
    gaps: [
      { skill: "Kubernetes", importance: 4, resources: [{ title: "Fake", url: "javascript:alert(1)" }] },
      { skill: "SQL", importance: 3 }
    ]
  });
  const second = report({
    gaps: [
      { skill: "SQL", importance: 5, resources: [{ title: "SQL course", provider: "Coursera", url: "https://example.com/sql" }] },
      { skill: "Kubernetes", importance: 2 }
    ]
  });
  const third = report({ gaps: [{ skill: "SQL", importance: 1 }] });
  const shared = sharedGaps([first, second, third]);
  assert.deepEqual(shared.map((gap) => gap.skill), ["SQL", "Kubernetes"]);
  assert.equal(shared[0].roles.length, 3);
  assert.equal(shared[0].importance, 5);
  assert.equal(shared[0].resource.url, "https://example.com/sql");
  assert.equal(shared[1].resource, null);
  assert.deepEqual(sharedGaps([first]), []);
  assert.deepEqual(sharedGaps(null), []);
});

test("diffReports matches by kind and skill and separates unmatched rows", () => {
  const base = report({
    fit: { score: 50 },
    requirements: [
      req({ skill: "A", status: "met", evidence: "Built A" }),
      req({ skill: "B", status: "partial", evidence: "Helped with B" }),
      req({ skill: "C", kind: "education", text: "Degree C", status: "missing" })
    ]
  });
  const next = report({
    fit: { score: 64 },
    requirements: [
      req({ skill: "A", text: "Reworded A", status: "partial", evidence: "Built A" }),
      req({ skill: "B", status: "partial", evidence: "Helped with B" }),
      req({ skill: "D", status: "met", evidence: "Shipped D" })
    ]
  });
  const diff = diffReports(base, next);
  assert.equal(diff.scoreBefore, 50);
  assert.equal(diff.scoreAfter, 64);
  assert.equal(diff.delta, 14);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].after.skill, "A");
  assert.equal(diff.changed[0].statusChanged, true);
  assert.equal(diff.changed[0].evidenceChanged, false);
  assert.deepEqual(diff.added.map((item) => item.skill), ["D"]);
  assert.deepEqual(diff.removed.map((item) => item.skill), ["C"]);
  assert.deepEqual(diff.unchanged.map((item) => item.after.skill), ["B"]);
  assert.equal(diff.matched.length, 2);
});

test("diffReports compares status and evidence exactly", () => {
  const base = report({ requirements: [req({ skill: "SQL", status: "met", evidence: "Built reports" })] });
  const same = report({ requirements: [req({ skill: "SQL", status: "met", evidence: "Built reports" })] });
  assert.equal(diffReports(base, same).changed.length, 0);

  const reworded = report({ requirements: [req({ skill: "SQL", status: "met", evidence: "built reports" })] });
  const evidenceDiff = diffReports(base, reworded);
  assert.equal(evidenceDiff.changed.length, 1);
  assert.equal(evidenceDiff.changed[0].statusChanged, false);
  assert.equal(evidenceDiff.changed[0].evidenceChanged, true);

  const renamed = report({ requirements: [req({ skill: "Advanced SQL", status: "met", evidence: "Built reports" })] });
  const unmatched = diffReports(base, renamed);
  assert.equal(unmatched.changed.length, 0);
  assert.equal(unmatched.added.length, 1);
  assert.equal(unmatched.removed.length, 1);
});

test("scoreOf uses the stored fit and recomputes old reports", () => {
  assert.equal(scoreOf(report({ fit: { score: "72" } })), 72);
  assert.equal(scoreOf(report({ fit: { score: null }, requirements: [req({ importance: 2, status: "met" })] })), 100);
  const legacy = report({
    fit: undefined,
    requirements: [
      req({ importance: 4, status: "met" }),
      req({ importance: 2, status: "partial" }),
      req({ importance: 4, status: "missing" })
    ]
  });
  assert.equal(scoreOf(legacy), 50);
  assert.equal(scoreOf(report({ fit: undefined, requirements: [] })), 0);
  assert.equal(scoreOf(null), 0);
});

test("sameRoleGroups needs two reports, groups by normalised title and sorts newest first", () => {
  const first = report({ id: "a", createdAt: "2026-12-01T00:00:00.000Z", job: { title: "Data Analyst", company: "Acme", url: "https://example.com/a" } });
  const second = report({ id: "b", createdAt: "2026-12-04T00:00:00.000Z", job: { title: " data analyst ", company: "Other Co", url: "https://example.com/b?ref=x" } });
  const third = report({ id: "c", createdAt: undefined });
  const other = report({ id: "d", job: { title: "Data Engineer" } });
  const untitled = report({ id: "e", job: { title: "" } });
  const groups = sameRoleGroups([first, second, third, other, untitled]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "Data Analyst");
  assert.deepEqual(groups[0].reports.map((item) => item.id), ["b", "a", "c"]);
  assert.deepEqual(sameRoleGroups([first, other]), []);
  assert.deepEqual(sameRoleGroups(null), []);
});

test("career stores are scoped per run and survive bad data", () => {
  const storage = memoryStorage();
  writeStore("compare", "run-a", { ids: ["one", "two"] }, storage);
  writeStore("compare", "run-b", { ids: ["three"] }, storage);
  assert.deepEqual(readStore("compare", "run-a", {}, storage), { ids: ["one", "two"] });
  assert.deepEqual(readStore("compare", "run-b", {}, storage), { ids: ["three"] });
  assert.deepEqual(readStore("compare", "run-c", { ids: [] }, storage), { ids: [] });

  const key = [...storage.data.keys()].find((item) => item.includes("run-a"));
  storage.data.set(key, "{not json");
  assert.deepEqual(readStore("compare", "run-a", { ids: [] }, storage), { ids: [] });

  storage.data.set(key, "[1,2,3]");
  assert.deepEqual(readStore("compare", "run-a", { ids: [] }, storage), { ids: [] });

  writeStore("compare", "run-a", { bad: 1n }, storage);
  assert.equal(storage.data.get(key), "[1,2,3]");

  const broken = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); }
  };
  assert.deepEqual(readStore("library", "run-a", { draft: "" }, broken), { draft: "" });
  assert.doesNotThrow(() => writeStore("library", "run-a", { draft: "x" }, broken));
  assert.deepEqual(readStore("library", "run-a", { draft: "" }, null), { draft: "" });
});

test("career.js exports the mount entry point and writes no HTML", () => {
  const source = fs.readFileSync(new URL("../public/career.js", import.meta.url), "utf8");
  assert.match(source, /export function mountCareer\(root, page, ctx = \{\}\)/);
  for (const pattern of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("]) {
    assert.equal(source.includes(pattern), false, `${pattern} must not be used`);
  }
  for (const page of ["library", "compare", "conditions", "interview", "changes"]) {
    assert.ok(source.includes(`${page}: mount`), `${page} page is mounted`);
  }
});
