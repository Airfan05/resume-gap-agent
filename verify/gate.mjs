import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";
import { launch } from "./cdp.mjs";
import { htmlToText } from "../src/extract.mjs";
import { fitFromRequirements } from "../src/score.mjs";
import { assertAllowedUrl, ALLOWED_HOSTS } from "../src/courses.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(ROOT, "..");
const PORT = 8147;
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = "deepseek-v4.1-flash-1017";
const PASSWORD = `gate-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
const SHOTS = path.join(APP, "shots");
const results = [];
const started = Date.now();
let session = "";

function record(id, name, ok, detail) {
  results.push({ id, name, ok, detail: String(detail ?? "") });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`${mark}  ${id.padEnd(4)} ${name}${detail ? `  ${String(detail).slice(0, 160)}` : ""}`);
}

async function check(id, name, fn) {
  try {
    const detail = await fn();
    record(id, name, true, detail);
  } catch (err) {
    record(id, name, false, err.message);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function normText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").replace(/\s+/g, " ").trim();
}

function rawGet(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path: pathname, method: "GET" }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

async function login(username, password) {
  const res = await fetch(`${BASE}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password }).toString(),
    redirect: "manual"
  });
  const header = res.headers.get("set-cookie") || "";
  return { status: res.status, location: res.headers.get("location"), cookie: header.split(";")[0] };
}

function authed(url, options = {}) {
  return fetch(url, { ...options, headers: { ...(options.headers || {}), cookie: session } });
}

async function waitFor(label, fn, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry until the deadline */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function makeDocx() {
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${fs.readFileSync(path.join(APP, "fixtures", "resume.txt"), "utf8").split("\n").map((line) => `<w:p><w:r><w:t xml:space="preserve">${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`)
  };
  return Buffer.from(zipSync(files));
}

const USER_STORE = path.join(os.tmpdir(), `rga-gate-users-${process.pid}.json`);
try { fs.rmSync(USER_STORE, { force: true }); } catch { /* first run */ }
const server = spawn(process.execPath, ["server.mjs"], {
  cwd: APP,
  env: {
    ...process.env,
    PORT: String(PORT),
    RGA_ALLOW_LOCAL: "1",
    RGA_PASSWORD: PASSWORD,
    RGA_HOURLY_LIMIT: "200",
    RGA_USER_HOURLY_LIMIT: "200",
    RGA_USERS_FILE: USER_STORE,
    RGA_SIGNUP: "open"
  },
  stdio: "ignore"
});

let browser = null;
try {
  fs.mkdirSync(SHOTS, { recursive: true });
  const owned = new Set(["idle-1440.png", "idle-390.png", "report-1440.png", "report-390.png"]);
  for (const file of fs.readdirSync(SHOTS)) {
    if (owned.has(file)) fs.rmSync(path.join(SHOTS, file));
  }

  await check("S1", "required files exist", () => {
    for (const rel of ["server.mjs", "ARCHITECTURE.md", "README.md", "HARNESS2.md", "src/agent.mjs", "src/report.mjs", "src/courses.mjs", "src/prompts.mjs", "src/auth.mjs", "public/index.html", "public/login.html", "public/capture.html", "public/capture.js", "public/profile.js", "public/sections.js", "data/courses.json", ".claude/skills/verify-resume-gap-agent/SKILL.md"]) {
      assert(fs.existsSync(path.join(APP, rel)), `missing ${rel}`);
    }
    return "files present";
  });

  await check("S2", "no remote resources in the client", () => {
    const bad = [];
    const patterns = [
      /<script[^>]+src=["']https?:/i,
      /<link[^>]+href=["']https?:/i,
      /<img[^>]+src=["']https?:/i,
      /@import\s+(?:url\()?["']?https?:/i,
      /url\(["']?https?:/i,
      /fetch\(["']https?:/i,
      /import\s+["']https?:/i
    ];
    for (const file of ["public/index.html", "public/styles.css", "public/app.js", "public/capture.html", "public/capture.js", "public/profile.js", "public/sections.js"]) {
      const src = fs.readFileSync(path.join(APP, file), "utf8");
      for (const pattern of patterns) {
        const match = src.match(pattern);
        if (match) bad.push(`${file}: ${match[0]}`);
      }
    }
    assert(bad.length === 0, bad.join(", "));
    return "0 remote resources";
  });

  await check("S3", "two runtime dependencies", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP, "package.json"), "utf8"));
    const names = Object.keys(pkg.dependencies || {});
    assert(names.length === 2, `expected 2, found ${names.join(",")}`);
    return names.join(", ");
  });

  await check("S4", "no leftover markers", () => {
    const faults = [];
    for (const rel of ["server.mjs", "src", "public", "verify/gate.mjs"]) {
      const target = path.join(APP, rel);
      const files = fs.statSync(target).isDirectory() ? fs.readdirSync(target).map((f) => path.join(target, f)) : [target];
      for (const file of files) {
        if (!fs.statSync(file).isFile()) continue;
        const src = fs.readFileSync(file, "utf8");
        for (const marker of ["TODO", "FIXME", "lorem ipsum"]) {
          if (src.includes(marker) && !file.endsWith("gate.mjs")) faults.push(`${path.basename(file)}:${marker}`);
        }
      }
    }
    assert(faults.length === 0, faults.join(", "));
    return "clean";
  });

  await check("S5", "catalogue is https and allowlisted", () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(APP, "data", "courses.json"), "utf8"));
    const entries = Object.values(catalog).flat();
    for (const entry of entries) {
      assertAllowedUrl(entry.url);
      if (entry.rating !== undefined) {
        const rating = Number(entry.rating);
        assert(Number.isFinite(rating) && rating >= 0 && rating <= 5, `bad rating ${entry.rating} for ${entry.url}`);
        assert(entry.ratingSource, `rating without a source: ${entry.url}`);
        assert(/^\d{4}-\d{2}-\d{2}$/.test(entry.ratingCheckedAt || ""), `rating without a check date: ${entry.url}`);
      }
    }
    assert(entries.length >= 30, `only ${entries.length} entries`);
    return `${Object.keys(catalog).length} skills, ${entries.length} resources`;
  });

  await check("S6", "catalogue links were verified live", () => {
    const report = JSON.parse(fs.readFileSync(path.join(APP, "verify", "linkcheck.json"), "utf8"));
    assert(report.total > 0 && report.ok === report.total, `${report.ok}/${report.total} ok`);
    const ageDays = (Date.now() - Date.parse(report.checkedAt)) / 86400000;
    assert(ageDays < 14, `linkcheck is ${ageDays.toFixed(1)} days old`);
    return `${report.ok}/${report.total}, ${ageDays.toFixed(1)}d old`;
  });

  await check("S7", "prompts forbid links and scores", () => {
    const src = fs.readFileSync(path.join(APP, "src", "prompts.mjs"), "utf8").toLowerCase();
    assert(src.includes("never output a url"), "missing URL ban");
    assert(src.includes("do not add skills"), "missing requirement grounding");
    assert(src.includes("verbatim quote"), "missing evidence rule");
    return "guardrails present";
  });

  await check("S8", "resume is redacted before the model call", () => {
    const agent = fs.readFileSync(path.join(APP, "src", "agent.mjs"), "utf8");
    assert(agent.includes("redact(resumeText)"), "agent does not redact");
    const redact = fs.readFileSync(path.join(APP, "src", "redact.mjs"), "utf8");
    for (const token of ["[email]", "[phone]", "[link]"]) assert(redact.includes(token), `redact missing ${token}`);
    return "redact wired";
  });

  await check("S9", "server guards SSRF and upload size", () => {
    const src = fs.readFileSync(path.join(APP, "server.mjs"), "utf8");
    assert(src.includes("MAX_BODY"), "no upload cap");
    const job = fs.readFileSync(path.join(APP, "src", "job.mjs"), "utf8");
    assert(job.includes("PRIVATE_HOST"), "no private host list");
    assert(job.includes("assertFetchableUrl"), "no url assertion");
    return "guarded";
  });

  await check("S10", "fonts are local and referenced", () => {
    const css = fs.readFileSync(path.join(APP, "public", "styles.css"), "utf8");
    for (const font of ["instrument-serif-400", "plex-sans-400", "plex-mono-400"]) {
      assert(css.includes(`/fonts/${font}.woff2`), `css does not reference ${font}`);
      assert(fs.existsSync(path.join(APP, "public", "fonts", `${font}.woff2`)), `missing ${font}.woff2`);
    }
    return "3 faces";
  });

  await check("S11", "no innerHTML with model data", () => {
    const src = fs.readFileSync(path.join(APP, "public", "app.js"), "utf8");
    assert(!/innerHTML\s*=/.test(src), "app.js assigns innerHTML");
    assert(src.includes("textContent"), "app.js does not use textContent");
    return "textContent only";
  });

  await check("S12", "unit tests pass", () => {
    const out = spawnSync(process.execPath, ["--test"], { cwd: APP, encoding: "utf8", timeout: 120000 });
    const text = `${out.stdout}\n${out.stderr}`;
    const fail = Number((text.match(/ℹ fail (\d+)/) || [])[1] || "999");
    const pass = Number((text.match(/ℹ pass (\d+)/) || [])[1] || "0");
    assert(fail === 0, `${fail} failing\n${text.slice(-1200)}`);
    assert(pass >= 35, `only ${pass} tests`);
    return `${pass} passed`;
  });

  await waitFor("health", async () => {
    const res = await fetch(`${BASE}/api/health`);
    return res.ok;
  }, 20000);

  await check("L1", "health reports the model and a key", async () => {
    const health = await (await fetch(`${BASE}/api/health`)).json();
    assert(health.ok === true, "not ok");
    assert(health.model === MODEL, `model is ${health.model}`);
    assert(health.hasKey === true, "no api key");
    assert(health.auth === true, "password protection not reported");
    return health.model;
  });

  await check("L15", "the landing is public and the API is closed", async () => {
    const res = await fetch(`${BASE}/api/analyze`, { method: "POST", body: new FormData() });
    assert(res.status === 401, `analyze HTTP ${res.status}`);
    const root = await fetch(`${BASE}/`, { redirect: "manual" });
    assert(root.status === 200, `root HTTP ${root.status}`);
    const html = await root.text();
    assert(/Know the gap/i.test(html), "welcome page missing");
    const signup = await fetch(`${BASE}/signup`, { redirect: "manual" });
    assert(signup.status === 200, `signup HTTP ${signup.status}`);
    const profile = await fetch(`${BASE}/profile`, { redirect: "manual" });
    assert(profile.status === 302 && profile.headers.get("location") === "/login", `profile page HTTP ${profile.status}`);
    return "welcome and signup public, API and profile closed";
  });

  await check("L16", "password login issues a session and refuses a wrong one", async () => {
    const wrong = await login("admin", "definitely-not-the-password");
    assert(wrong.status === 303 && wrong.location === "/login?e=1", JSON.stringify(wrong));
    assert(!wrong.cookie, "a wrong password received a cookie");
    const form = await (await fetch(`${BASE}/login`)).text();
    assert(/type="password"/.test(form), "login form missing");
    assert(/name="username"/.test(form), "login form has no username field");
    const good = await login("admin", PASSWORD);
    assert(good.status === 303 && good.location === "/", JSON.stringify(good));
    assert(good.cookie.startsWith("rga_session="), good.cookie);
    session = good.cookie;
    return "session issued";
  });

  const docx = makeDocx();
  let analysis = null;

  await check("L2", "docx upload analysis returns 200", async () => {
    const form = new FormData();
    form.append("resume", new Blob([docx], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "resume.docx");
    form.append("jobUrl", `${BASE}/fixtures/job-platform.html`);
    const t0 = Date.now();
    const res = await authed(`${BASE}/api/analyze`, { method: "POST", body: form });
    const body = await res.json();
    assert(res.status === 200, `HTTP ${res.status}: ${body.error || ""}`);
    analysis = body;
    const seconds = (Date.now() - t0) / 1000;
    assert(seconds < 90, `took ${seconds}s`);
    assert(/Platform Engineer/i.test(analysis.job.title), `analysed "${analysis.job.title}"`);
    assert(analysis.job.url.endsWith("/fixtures/job-platform.html"), `read ${analysis.job.url}`);
    return `${seconds.toFixed(1)}s`;
  });

  await check("L3", "requirements are grounded and evidence is in the resume", () => {
    assert(Array.isArray(analysis.requirements), "no requirements");
    assert(analysis.requirements.length >= 5 && analysis.requirements.length <= 25, `${analysis.requirements.length} requirements`);
    const resumeNorm = normText(fs.readFileSync(path.join(APP, "fixtures", "resume.txt"), "utf8"));
    const jobNorm = normText(htmlToText(fs.readFileSync(path.join(APP, "fixtures", "job-platform.html"), "utf8")));
    for (const req of analysis.requirements) {
      assert(["met", "partial", "missing"].includes(req.status), `bad status ${req.status}`);
      assert(Number.isInteger(req.importance) && req.importance >= 1 && req.importance <= 5, `bad importance ${req.importance}`);
      assert(typeof req.text === "string" && req.text.length > 3, "bad requirement text");
      const tokens = req.text.toLowerCase().split(/[^a-z0-9+#.]+/).filter((token) => token.length >= 4);
      const grounded = tokens.length > 0
        ? tokens.some((token) => jobNorm.includes(token))
        : jobNorm.includes(normText(req.skill));
      assert(grounded, `${req.skill}: requirement is not in the fixture posting`);
      if (req.status !== "missing") {
        assert(req.evidence.length > 0, `${req.skill} claims coverage without evidence`);
        assert(resumeNorm.includes(normText(req.evidence)), `${req.skill}: evidence is not in the fixture resume`);
      }
    }
    return `${analysis.requirements.length} requirements`;
  });

  await check("L4", "score is recomputable from the skill criteria", () => {
    const criteria = analysis.requirements.filter((r) => r.kind === "skill");
    const expected = fitFromRequirements(criteria);
    assert(analysis.fit.score === expected.score, `${analysis.fit.score} != ${expected.score}`);
    assert(analysis.fit.verdict === expected.verdict, "verdict mismatch");
    return `${expected.score}/100 ${expected.verdict}`;
  });

  await check("L5", "the named model answered", () => {
    assert(analysis.model === MODEL, `model is ${analysis.model}`);
    assert(analysis.elapsedMs > 0, "no elapsed time");
    return analysis.model;
  });

  await check("L6", "every course link is allowlisted https", () => {
    assert(analysis.gaps.length > 0, "no gaps to check");
    let count = 0;
    for (const gap of analysis.gaps) {
      assert(Array.isArray(gap.resources), `${gap.skill} has no resources array`);
      if (gap.kind !== "skill") {
        assert(gap.resources.length === 0, `${gap.skill} is ${gap.kind} but carries ${gap.resources.length} resources`);
        continue;
      }
      assert(gap.resources.length <= 3, `${gap.skill} has ${gap.resources.length} resources`);
      for (const resource of gap.resources) {
        assert(resource.kind === "course", `${gap.skill} returned a ${resource.kind} link instead of a course`);
        assertAllowedUrl(resource.url);
        assert(resource.url.startsWith("https://"), "not https");
        assert(!resource.url.includes("example.invalid"), "fixture link");
        count += 1;
      }
    }
    return `${count} links`;
  });

  await check("L7", "at least one curated course survived", () => {
    const curated = analysis.gaps.flatMap((g) => g.resources).filter((r) => r.kind === "course");
    assert(curated.length > 0, "no curated course survived");
    return `${curated.length} curated`;
  });

  await check("L8", "evaluated requirement coverage", () => {
    const counts = analysis.fit;
    const criteria = analysis.requirements.filter((r) => r.kind === "skill").length;
    assert(counts.met + counts.partial + counts.missing === criteria, `counts do not add up to ${criteria} skill criteria`);
    assert(counts.score === analysis.fit.score, "score drift");
    return `${counts.met}/${counts.partial}/${counts.missing}`;
  });

  await check("L9", "analysis is persisted and readable", async () => {
    const res = await authed(`${BASE}/api/runs/${analysis.id}`);
    assert(res.status === 200, `HTTP ${res.status}`);
    const stored = await res.json();
    assert(stored.id === analysis.id, "id mismatch");
    assert(stored.requirements.length === analysis.requirements.length, "stored copy differs");
    return analysis.id;
  });

  await check("L10", "empty request is refused", async () => {
    const form = new FormData();
    form.append("jobText", "x");
    const res = await authed(`${BASE}/api/analyze`, { method: "POST", body: form });
    assert(res.status === 400, `HTTP ${res.status}`);
    const body = await res.json();
    assert(/resume/i.test(body.error), body.error);
    return "400";
  });

  await check("L11", "private network links are refused", async () => {
    const form = new FormData();
    form.append("resumeText", "A".repeat(120));
    form.append("jobUrl", "http://10.1.2.3/job");
    const res = await authed(`${BASE}/api/analyze`, { method: "POST", body: form });
    assert(res.status === 400, `HTTP ${res.status}`);
    const body = await res.json();
    assert(/private/i.test(body.error), body.error);
    return "blocked";
  });

  await check("L12", "unknown run returns 404", async () => {
    const res = await authed(`${BASE}/api/runs/r_0000000000000000`);
    assert(res.status === 404, `HTTP ${res.status}`);
    return "404";
  });

  await check("L13", "live link check passes", () => {
    const out = spawnSync(process.execPath, ["verify/linkcheck.mjs"], { cwd: APP, encoding: "utf8", timeout: 180000 });
    assert(out.status === 0, `${out.stdout}\n${out.stderr}`.slice(-800));
    return (out.stdout.match(/linkcheck:.*/) || ["linkcheck ok"])[0].trim();
  });

  await check("L14", "a malformed path returns 400 and the server survives", async () => {
    const status = await rawGet("/%E0%A4%A");
    assert(status === 400, `HTTP ${status}`);
    const health = await fetch(`${BASE}/api/health`);
    assert(health.status === 200, "server stopped answering");
    return "400, alive";
  });

  await check("L18", "the internship case stays out of courses", () => {
    const out = spawnSync(process.execPath, ["verify/internship.mjs", BASE], {
      cwd: APP,
      encoding: "utf8",
      timeout: 180000,
      env: { ...process.env, RGA_PASSWORD: PASSWORD }
    });
    assert(out.status === 0, `${out.stdout}\n${out.stderr}`.slice(-1200));
    return "availability met, no courses";
  });

  await check("L19", "resume extraction refuses bad input", async () => {
    const wrongType = await authed(`${BASE}/api/resume/text`, { method: "POST", body: "x" });
    assert(wrongType.status === 415, `no multipart: HTTP ${wrongType.status}`);
    const form = new FormData();
    form.append("resumeText", "x");
    const noFile = await authed(`${BASE}/api/resume/text`, { method: "POST", body: form });
    assert(noFile.status === 400, `no file: HTTP ${noFile.status}`);
    return "415 and 400";
  });

  await check("L20", "sign-up creates an isolated account", async () => {
    const username = `gate${Date.now().toString(36)}`;
    const body = new URLSearchParams({ username, password: "test-only-gate-pass" }).toString();
    const signup = await fetch(`${BASE}/signup`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual"
    });
    assert(signup.status === 303, `signup HTTP ${signup.status}`);
    assert(signup.headers.get("location") === "/", `signup location ${signup.headers.get("location")}`);
    const cookie = (signup.headers.get("set-cookie") || "").split(";")[0];
    assert(cookie.startsWith("rga_session="), "signup issued no session");
    const me = await (await fetch(`${BASE}/api/me`, { headers: { cookie } })).json();
    assert(me.username === username, JSON.stringify(me));
    const stolen = await fetch(`${BASE}/api/runs/${analysis.id}`, { headers: { cookie } });
    assert(stolen.status === 404, `another account read a run: HTTP ${stolen.status}`);
    const duplicate = await fetch(`${BASE}/signup`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual"
    });
    assert(duplicate.status === 303 && duplicate.headers.get("location") === "/signup?e=exists", `duplicate ${duplicate.status}`);
    return `${username} isolated`;
  });

  browser = await launch({ width: 1440, height: 1000 });
  await browser.send("Network.enable");
  await browser.send("Network.setCookie", {
    name: "rga_session",
    value: session.slice("rga_session=".length),
    domain: "127.0.0.1",
    path: "/",
    httpOnly: true,
    sameSite: "Lax"
  });
  const consoleErrors = [];
  browser.on("Runtime.exceptionThrown", (p) => consoleErrors.push(p.exceptionDetails?.exception?.description || "exception"));
  browser.on("Log.entryAdded", (p) => {
    if (p.entry.level === "error") consoleErrors.push(p.entry.text);
  });
  browser.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") consoleErrors.push(p.args.map((a) => a.value || a.description).join(" "));
  });

  await check("U1", "page loads with no console errors", async () => {
    await browser.goto(BASE);
    await new Promise((r) => setTimeout(r, 500));
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return "clean";
  });

  await check("U2", "one h1 and every control named", async () => {
    const audit = await browser.evaluate(`(() => {
      const h1 = document.querySelectorAll("h1").length;
      const unnamed = [...document.querySelectorAll("button, a[href], input, textarea")].filter((el) => {
        if (el.type === "hidden") return false;
        const label = el.getAttribute("aria-label") || el.textContent.trim() || el.value ||
          (el.id && document.querySelector('label[for="' + el.id + '"]')?.textContent.trim());
        return !label;
      }).map((el) => el.tagName + "." + el.className);
      return { h1, unnamed };
    })()`);
    assert(audit.h1 === 1, `h1 count ${audit.h1}`);
    assert(audit.unnamed.length === 0, `unnamed: ${audit.unnamed.join(", ")}`);
    return "named";
  });

  await check("U3", "text contrast meets AA in both themes", async () => {
    const ratios = await browser.evaluate(`(() => {
      const lum = (rgb) => {
        const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const parse = (c) => c.match(/\\d+/g).slice(0, 3).map(Number);
      const ratio = (a, b) => { const [x, y] = [lum(parse(a)), lum(parse(b))].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const body = getComputedStyle(document.body);
      const paper = body.backgroundColor;
      const ink = getComputedStyle(document.querySelector("h1")).color;
      const muted = getComputedStyle(document.querySelector(".sub")).color;
      const out = { day: { ink: ratio(ink, paper), muted: ratio(muted, paper) } };
      document.documentElement.dataset.theme = "night";
      const nightPaper = getComputedStyle(document.body).backgroundColor;
      out.night = {
        ink: ratio(getComputedStyle(document.querySelector("h1")).color, nightPaper),
        muted: ratio(getComputedStyle(document.querySelector(".sub")).color, nightPaper)
      };
      document.documentElement.dataset.theme = "day";
      return out;
    })()`);
    for (const theme of ["day", "night"]) {
      assert(ratios[theme].ink >= 4.5, `${theme} ink ${ratios[theme].ink.toFixed(2)}`);
      assert(ratios[theme].muted >= 4.5, `${theme} muted ${ratios[theme].muted.toFixed(2)}`);
    }
    return `day ${ratios.day.ink.toFixed(1)}/${ratios.day.muted.toFixed(1)}, night ${ratios.night.ink.toFixed(1)}/${ratios.night.muted.toFixed(1)}`;
  });

  await check("U4", "focus ring is visible on a real click", async () => {
    const box = await browser.evaluate(`(() => { const r = document.getElementById("jobUrl").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await browser.send("Page.bringToFront");
    await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
    await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 150));
    const outline = await browser.evaluate(`(() => {
      const el = document.getElementById("jobUrl");
      const s = getComputedStyle(el);
      return { focused: document.activeElement === el, width: s.outlineWidth, style: s.outlineStyle, color: s.outlineColor };
    })()`);
    assert(outline.focused, "input did not take focus");
    assert(outline.style !== "none" && parseFloat(outline.width) >= 2, JSON.stringify(outline));
    return `${outline.width} ${outline.style}`;
  });

  await check("U5", "sample loads and the form enables", async () => {
    await browser.evaluate("document.getElementById('sampleBtn').click()");
    await waitFor("sample text", () => browser.evaluate("document.getElementById('jobText').value.length > 400"));
    const state = await browser.evaluate("({ resume: document.getElementById('resumeText').value.length, job: document.getElementById('jobText').value.length })");
    assert(state.resume > 500, `resume ${state.resume}`);
    assert(state.job > 400, `job ${state.job}`);
    return `${state.resume}/${state.job} chars`;
  });

  await check("U6", "the UI runs an analysis and renders it", async () => {
    await browser.evaluate("document.getElementById('submitBtn').click()");
    await waitFor("report", () => browser.evaluate("!document.getElementById('report').hidden && document.querySelectorAll('.gap').length > 0"), 150000);
    const state = await browser.evaluate(`({
      score: document.querySelector(".score")?.textContent || "",
      gaps: document.querySelectorAll(".gap").length,
      links: document.querySelectorAll(".resource").length,
      idleHidden: document.getElementById("idle").hidden,
      formHidden: getComputedStyle(document.querySelector(".intake")).display === "none"
    })`);
    assert(state.gaps > 0, "no gaps");
    assert(state.links > 0, "no links");
    assert(state.idleHidden, "specimen still visible");
    assert(state.formHidden, "intake column still visible beside the report");
    return `${state.gaps} gaps, ${state.links} links`;
  });

  await check("U7", "rendered links are allowlisted and safe", async () => {
    const links = await browser.evaluate(`[...document.querySelectorAll(".resource")].map((a) => ({ href: a.href, rel: a.rel, target: a.target }))`);
    assert(links.length > 0, "no links rendered");
    for (const link of links) {
      assertAllowedUrl(link.href);
      assert(link.target === "_blank", "missing target");
      assert(/noopener/.test(link.rel), "missing noopener");
    }
    return `${links.length} links`;
  });

  await check("U8", "deep link restores the same analysis", async () => {
    const href = await browser.evaluate("location.href");
    assert(/\?run=r_[a-f0-9]+/.test(href), href);
    const second = await launch({ width: 1440, height: 900 });
    try {
      await second.send("Network.enable");
      await second.send("Network.setCookie", {
        name: "rga_session",
        value: session.slice("rga_session=".length),
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax"
      });
      await second.goto(href);
      await waitFor("restored report", () => second.evaluate("!document.getElementById('report').hidden"), 20000);
      const gaps = await second.evaluate("document.querySelectorAll('.gap').length");
      assert(gaps > 0, "restored report has no gaps");
      return `${gaps} gaps restored`;
    } finally {
      await second.close();
    }
  });

  await check("U9", "no horizontal overflow at 390", async () => {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 400));
    const state = await browser.evaluate("({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })");
    assert(state.scroll <= state.client + 1, `scrollWidth ${state.scroll} > ${state.client}`);
    return `${state.scroll}px`;
  });

  await check("U10", "tap targets are at least 41px tall", async () => {
    const short = await browser.evaluate(`[...document.querySelectorAll("button, a.resource, .switch button")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.height < 41;
    }).map((el) => el.tagName + "." + el.className + ":" + Math.round(el.getBoundingClientRect().height))`);
    assert(short.length === 0, short.join(", "));
    return "all tall enough";
  });

  await check("U11", "new analysis returns to the input state", async () => {
    await browser.evaluate("[...document.querySelectorAll('.ghost')].find((b) => b.textContent.includes('new analysis')).click()");
    await new Promise((r) => setTimeout(r, 400));
    const state = await browser.evaluate(`({
      reportHidden: document.getElementById("report").hidden,
      reportDisplay: getComputedStyle(document.getElementById("report")).display,
      intake: getComputedStyle(document.querySelector(".intake")).display,
      idle: !document.getElementById("idle").hidden
    })`);
    assert(state.reportHidden, "report still flagged visible");
    assert(state.reportDisplay === "none", `report display ${state.reportDisplay}`);
    assert(state.intake !== "none", "intake still hidden");
    assert(state.idle, "specimen not restored");
    return "back to the form";
  });

  await check("U12", "screenshots captured at both widths", async () => {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await browser.goto(BASE);
    await new Promise((r) => setTimeout(r, 400));
    await browser.screenshot(path.join(SHOTS, "idle-1440.png"));
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate("window.scrollTo(0,0)");
    await new Promise((r) => setTimeout(r, 300));
    await browser.screenshot(path.join(SHOTS, "idle-390.png"));
    await browser.goto(`${BASE}/?run=${analysis.id}`);
    await waitFor("report again", () => browser.evaluate("!document.getElementById('report').hidden"), 20000);
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate("window.scrollTo(0,0)");
    await new Promise((r) => setTimeout(r, 400));
    await browser.screenshot(path.join(SHOTS, "report-390.png"));
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate("window.scrollTo(0,0)");
    await new Promise((r) => setTimeout(r, 400));
    await browser.screenshot(path.join(SHOTS, "report-1440.png"));
    for (const file of ["report-390.png", "report-1440.png", "idle-1440.png", "idle-390.png"]) {
      assert(fs.existsSync(path.join(SHOTS, file)), `missing ${file}`);
    }
    const width = (file) => fs.readFileSync(path.join(SHOTS, file)).readUInt32BE(16);
    assert(width("idle-1440.png") === 1440, `idle-1440 is ${width("idle-1440.png")}px`);
    assert(width("report-1440.png") === 1440, `report-1440 is ${width("report-1440.png")}px`);
    assert(width("idle-390.png") === 390, `idle-390 is ${width("idle-390.png")}px`);
    assert(width("report-390.png") === 390, `report-390 is ${width("report-390.png")}px`);
    return "4 shots, correct widths";
  });

  await check("U13", "theme toggle persists", async () => {
    const state = await browser.evaluate(`(() => {
      document.getElementById("themeBtn").click();
      const now = document.documentElement.dataset.theme;
      const stored = localStorage.getItem("rga-theme");
      document.getElementById("themeBtn").click();
      return { now, stored, back: document.documentElement.dataset.theme };
    })()`);
    assert(state.now === "night" && state.stored === "night", JSON.stringify(state));
    assert(state.back === "day", "did not toggle back");
    return "day/night persisted";
  });

  await check("U14", "no console errors after the run", () => {
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return "clean";
  });

  await check("U15", "capture page builds a working bookmarklet", async () => {
    await browser.goto(`${BASE}/capture`);
    const page = await browser.evaluate(`(() => {
      const link = document.getElementById("bookmarklet");
      return {
        h1: document.querySelector("h1")?.textContent || "",
        href: link.getAttribute("href") || "",
        code: document.getElementById("code").value,
        secrets: /xpl_|rga_session|TdgR/.test(document.body.innerHTML)
      };
    })()`);
    assert(/Capture the posting/i.test(page.h1), page.h1);
    assert(page.href.startsWith("javascript:"), "bookmarklet is not a javascript: url");
    assert(page.href.includes("#job="), "bookmarklet does not pass the fragment");
    assert(page.href.includes("jobPostingDescription"), "bookmarklet lacks the Workday selector");
    assert(page.href.includes(BASE), "bookmarklet does not target this app");
    assert(page.code === page.href, "the shown code differs from the link");
    assert(page.secrets === false, "the capture page leaks a secret");
    return "bookmarklet wired";
  });

  await check("U16", "a captured fragment fills the posting box", async () => {
    const payload = "Platform Engineer at Northwind Data. Kubernetes, Terraform and AWS.".repeat(8);
    await browser.goto(`${BASE}/#job=${encodeURIComponent(payload)}`);
    await waitFor("app ready", () => browser.evaluate("document.documentElement.dataset.ready === '1'"), 20000);
    const state = await browser.evaluate(`({
      job: document.getElementById("jobText").value.length,
      mode: document.querySelector('.switch button[data-group="job"][aria-pressed="true"]')?.dataset.mode,
      visible: !document.querySelector('[data-panel="job-text"]').hidden,
      hash: location.hash,
      focused: document.activeElement === document.getElementById("jobText")
    })`);
    assert(state.job >= 200, `job text ${state.job}`);
    assert(state.mode === "text", `mode ${state.mode}`);
    assert(state.visible, "paste panel is hidden");
    assert(state.hash === "", `fragment not cleared: ${state.hash}`);
    assert(state.focused, "captured text is not focused");
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return `${state.job} chars prefilled`;
  });

  await check("U18", "the glass island is a live icon row, hidden at idle", async () => {
    await browser.goto(BASE);
    await waitFor("app ready", () => browser.evaluate("document.documentElement.dataset.ready === '1'"), 20000);
    const hiddenAtIdle = await browser.evaluate("document.getElementById('workspace-nav').hidden");
    assert(hiddenAtIdle, "island is visible with no report");

    await browser.goto(`${BASE}/?run=${analysis.id}`);
    await waitFor("report for island", () => browser.evaluate("!document.getElementById('report').hidden"), 30000);
    await new Promise((r) => setTimeout(r, 300));
    const row = await browser.evaluate(`(() => {
      const links = [...document.querySelectorAll("#island-links a")];
      return {
        shown: !document.getElementById("workspace-nav").hidden,
        count: links.length,
        profile: links.some((a) => (a.getAttribute("href") || "").includes("/profile")),
        labelled: links.every((a) => a.getAttribute("aria-label")),
        icons: links.every((a) => a.querySelector("svg"))
      };
    })()`);
    assert(row.shown, "island is hidden when a report exists");
    assert(row.count === 7, `expected 7 icon links, found ${row.count}`);
    assert(row.profile === false, "the profile link is still in the island");
    assert(row.labelled, "an island icon has no accessible name");
    assert(row.icons, "an island link has no icon");

    await browser.evaluate(`window.dispatchEvent(new CustomEvent("rga:status", { detail: { text: "Probing evidence", busy: true } }))`);
    const live = await browser.evaluate(`({
      label: document.getElementById("island-label").textContent,
      busy: document.getElementById("workspace-nav").classList.contains("is-busy")
    })`);
    assert(live.label === "Probing evidence" && live.busy, JSON.stringify(live));
    await browser.evaluate(`window.dispatchEvent(new CustomEvent("rga:status", { detail: { text: "Analysis", busy: false } }))`);
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return `${row.count} icons, live status`;
  });

  await check("U17", "the profile survives a reload, edits by section, and submits without a file", async () => {
    await browser.goto(BASE);
    await waitFor("app ready", () => browser.evaluate("document.documentElement.dataset.ready === '1'"), 20000);
    if (await browser.evaluate("!document.getElementById('profile').hidden")) {
      await browser.evaluate("document.getElementById('forgetProfile').click()");
      await waitFor("profile cleared", () => browser.evaluate("document.getElementById('profile').hidden"), 10000);
    }
    await browser.setFileInput("#resume", path.join(APP, "fixtures", "resume.txt"));
    await browser.evaluate("document.getElementById('resume').dispatchEvent(new Event('change'))");
    await waitFor("file profile", () => browser.evaluate("/resume\\.txt/i.test(document.getElementById('profileName').textContent)"), 30000);
    const name = await browser.evaluate("document.getElementById('profileName').textContent");
    assert(/resume\.txt/i.test(name), `profile name ${name}`);

    await browser.goto(BASE);
    await waitFor("profile restored", () => browser.evaluate("!document.getElementById('profile').hidden"), 20000);
    const restored = await browser.evaluate("document.getElementById('profileName').textContent");
    assert(restored === name, `profile name changed after reload: ${restored} !== ${name}`);

    await browser.evaluate("document.getElementById('editProfile').click()");
    await waitFor("editor", () => browser.evaluate("document.querySelectorAll('#profileSections textarea').length > 1"));
    await browser.evaluate(`(() => {
      const area = document.querySelector('#profileSections textarea');
      area.value = area.value + " EDITED";
      document.getElementById('saveProfileBtn').click();
    })()`);
    await waitFor("editor closed", () => browser.evaluate("document.getElementById('profileEdit').hidden"), 10000);

    await browser.goto(BASE);
    await waitFor("profile back", () => browser.evaluate("!document.getElementById('profile').hidden"), 20000);
    await browser.evaluate("document.getElementById('editProfile').click()");
    await waitFor("editor again", () => browser.evaluate("document.querySelectorAll('#profileSections textarea').length > 1"));
    const edited = await browser.evaluate("document.querySelector('#profileSections textarea').value.includes('EDITED')");
    assert(edited, "the section edit did not persist");
    await browser.evaluate("document.getElementById('cancelProfileBtn').click()");

    await browser.evaluate(`(async () => {
      const html = await fetch('/fixtures/job-platform.html').then((r) => r.text());
      const holder = document.createElement('div');
      holder.innerHTML = html;
      document.getElementById('jobText').value = holder.innerText;
      document.querySelector('.switch button[data-group="job"][data-mode="text"]').click();
      window.__sent = null;
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (String(url).includes('/api/analyze') && options?.body instanceof FormData) {
          window.__sent = { text: options.body.get('resumeText') || '', hasFile: options.body.has('resume') };
        }
        return original(url, options);
      };
      document.getElementById('submitBtn').click();
    })()`);
    await waitFor("profile report", () => browser.evaluate("!document.getElementById('report').hidden && document.querySelectorAll('.gap').length > 0"), 150000);
    const gaps = await browser.evaluate("document.querySelectorAll('.gap').length");
    const sent = await browser.evaluate("window.__sent");
    assert(gaps > 0, "no report from the saved profile");
    assert(sent && sent.text.includes("EDITED"), "the edited profile text was not sent");
    assert(sent && sent.hasFile === false, "a file was uploaded at submit");
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return `${gaps} gaps from the saved profile`;
  });

  await check("U19", "the profile page updates identity and shows the saved resume", async () => {
    await browser.goto(`${BASE}/profile`);
    await waitFor("profile page", () => browser.evaluate("document.querySelector('h1')?.textContent.includes('Your profile')"), 20000);
    const name = await browser.evaluate("document.getElementById('profileName').textContent");
    assert(/resume\.txt/i.test(name), `profile page name ${name}`);
    const facts = await browser.evaluate("document.getElementById('resumeFacts').innerText");
    assert(/Backend engineer/i.test(facts), `resume facts missing headline: ${facts}`);
    assert(/Node\.js/i.test(facts), `resume facts missing skills: ${facts}`);
    await browser.evaluate(`(() => {
      document.getElementById('displayName').value = 'Ahmad';
      document.getElementById('targetRole').value = 'Platform engineer';
      document.getElementById('saveIdentity').click();
    })()`);
    await browser.goto(`${BASE}/profile`);
    await waitFor("profile page again", () => browser.evaluate("document.getElementById('displayName')"), 20000);
    const state = await browser.evaluate(`({ name: document.getElementById('displayName').value, role: document.getElementById('targetRole').value })`);
    assert(state.name === "Ahmad" && state.role === "Platform engineer", JSON.stringify(state));
    assert(consoleErrors.length === 0, consoleErrors.join(" | "));
    return "identity saved";
  });

  const failed = results.filter((r) => !r.ok);
  const summary = {
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    model: MODEL,
    results
  };
  fs.writeFileSync(path.join(ROOT, "gate.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const lines = [
    `# Gate ${failed.length === 0 ? "PASS" : "FAIL"}`,
    "",
    `${summary.passed}/${summary.total} checks in ${(summary.durationMs / 1000).toFixed(1)} s. Model ${MODEL}.`,
    "",
    "| id | check | result | detail |",
    "|---|---|---|---|",
    ...results.map((r) => `| ${r.id} | ${r.name} | ${r.ok ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "\\|").slice(0, 120)} |`)
  ];
  fs.writeFileSync(path.join(SHOTS, "GATE.md"), `${lines.join("\n")}\n`);
  console.log(`\nGATE: ${failed.length === 0 ? "PASS" : "FAIL"} ${summary.passed}/${summary.total} in ${(summary.durationMs / 1000).toFixed(1)}s`);
  process.exitCode = failed.length === 0 ? 0 : 1;
} catch (err) {
  console.error("gate crashed:", err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.kill();
}
