const base = process.argv[2] || "http://127.0.0.1:8097";
const password = process.env.RGA_PASSWORD;
if (!password) {
  console.error("set RGA_PASSWORD");
  process.exit(2);
}

const RESUME = `AHMAD IRFAN
Backend engineer, Kuala Lumpur

EXPERIENCE
Built REST APIs in Node.js and Python. Migrated services to Docker.
Wrote SQL reports for an operations team.

SKILLS
Node.js, Python, Docker, SQL, Git.`;

const JOB = `Service Assurance Engineer

Requirements
- Provide first-level support for daily FTTx service assurance cases, including initial troubleshooting and service impact verification
- Work with OLT and GPON access networks
- Track faults and report service impact
- Strong documentation and escalation discipline`;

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

const rose = analysis.gaps.find((g) => /fttx|service assurance/i.test(g.skill) || /fttx/i.test(g.requirement));
const status = analysis.requirements.find((r) => rose && r.id === rose.id);
console.log(JSON.stringify({
  id: analysis.id,
  model: analysis.model,
  fit: analysis.fit,
  requirement: status ? { skill: status.skill, status: status.status, evidence: status.evidence } : null,
  gap: rose ? { skill: rose.skill, kind: rose.kind, resources: rose.resources.map((r) => ({ provider: r.provider, title: r.title, url: r.url, kind: r.kind })) } : null
}, null, 2));

const failures = [];
if (!rose) failures.push("no FTTx gap produced");
if (rose) {
  if (rose.kind !== "skill") failures.push(`FTTx gap has kind ${rose.kind}`);
  if (rose.resources.length === 0) failures.push("FTTx gap has no resources");
  for (const resource of rose.resources) {
    if (resource.kind !== "course") failures.push(`FTTx gap returned a ${resource.kind} link`);
    if (/\/search|results\?search_query|learning\/search/.test(resource.url)) failures.push(`FTTx gap returned a search URL: ${resource.url}`);
  }
}
if (failures.length) {
  console.error("FAIL:", failures.join(" | "));
  process.exit(1);
}
console.log("OK: FTTx service assurance resolves to specific courses, no search links");
