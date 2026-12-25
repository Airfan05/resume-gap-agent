const base = process.argv[2] || "http://127.0.0.1:8097";
const password = process.env.RGA_PASSWORD;
if (!password) {
  console.error("set RGA_PASSWORD");
  process.exit(2);
}

const RESUME = `AHMAD IRFAN
Backend engineer, Kuala Lumpur

SUMMARY
Available from January 2027 for up to six months.

EXPERIENCE
Built REST APIs in Node.js. Migrated services to Docker.

SKILLS
Node.js, Python, Docker, SQL

EDUCATION
BSc Computer Science, Universiti Malaya, 2019.`;

const JOB = `Software Engineering Intern

Internship duration: starting January, up to 6 months.

Requirements
- Kubernetes in production
- Node.js APIs
- Bachelor's degree in Computer Science
- Available for a six month internship starting January`;

const login = await fetch(`${base}/login`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ username: "admin", password }).toString(),
  redirect: "manual"
});
const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
if (login.status !== 303 || !cookie) {
  console.error("login failed", login.status);
  process.exit(1);
}

const form = new FormData();
form.append("resumeText", RESUME);
form.append("jobText", JOB);
const res = await fetch(`${base}/api/analyze`, { method: "POST", body: form, headers: { cookie } });
const analysis = await res.json();
if (!res.ok) {
  console.error("analyze failed", res.status, analysis.error);
  process.exit(1);
}

const rows = analysis.requirements.map((r) => ({ skill: r.skill, kind: r.kind, status: r.status, evidence: r.evidence }));
console.log(JSON.stringify({ model: analysis.model, fit: analysis.fit, requirements: rows, gaps: analysis.gaps.map((g) => ({ skill: g.skill, kind: g.kind, resources: g.resources.map((x) => x.kind) })) }, null, 2));

const { resolveResources } = await import("../src/courses.mjs");
const logistics = analysis.requirements.filter((r) => r.kind === "logistics");
const failures = [];
if (logistics.length === 0) failures.push("no logistics requirement detected");
for (const req of logistics) {
  if (/internship|availab/i.test(req.text) && req.status !== "met") failures.push(`${req.skill} should be met from the availability line, got ${req.status}`);
}
for (const gap of analysis.gaps) {
  if (gap.kind !== "skill") {
    if (gap.resources.length > 0) failures.push(`${gap.skill} (${gap.kind}) carries resources`);
    continue;
  }
  if (gap.resources.some((r) => r.kind !== "course")) failures.push(`${gap.skill} returned a ${gap.resources.find((r) => r.kind !== "course").kind} link`);
  const expected = resolveResources(gap.skill, { limit: 3 });
  if (expected.length > 0 && gap.resources.length === 0) failures.push(`${gap.skill} is catalogued but the report is empty`);
}
if (failures.length) {
  console.error("FAIL:", failures.join(" | "));
  process.exit(1);
}
console.log("OK: logistics stays out of courses, availability is met, skills use curated courses");
