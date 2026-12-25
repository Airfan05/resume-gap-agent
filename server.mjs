import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig } from "./src/config.mjs";
import { validScoutTurns, replyAsScout } from "./src/scout.mjs";
import { createScoutSpeech } from "./src/scout-speech.mjs";
import { extractResume, ExtractError } from "./src/extract.mjs";
import { loadJob, JobError } from "./src/job.mjs";
import { analyze } from "./src/agent.mjs";
import { LlmError } from "./src/llm.mjs";
import { ModelError } from "./src/report.mjs";
import { saveRun, readRun } from "./src/store.mjs";
import {
  CoachError,
  COACH_DIR,
  startSession,
  nextSession,
  answerSession,
  approveSession,
  stopSession,
  readCoachSession,
  saveCoachSession
} from "./src/coach.mjs";
import {
  passwordRequired,
  verifyUser,
  createUser,
  signupAllowed,
  createSession,
  sessionUser,
  validSession,
  destroySession,
  tooManyAttempts,
  recordFailure,
  clearAttempts
} from "./src/auth.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const FIXTURES = path.join(ROOT, "fixtures");
const MAX_BODY = 8 * 1024 * 1024;
const MAX_SPEECH_BODY = 16 * 1024;
const MAX_COACH_BODY = 64 * 1024;
const MAX_COACH_INFLIGHT = 2;
const MAX_INFLIGHT = 4;
const COACH_HOURLY_LIMIT = (() => {
  const parsed = Number(process.env.RGA_COACH_HOURLY_LIMIT ?? 120);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 120;
})();
const HOURLY_LIMIT = (() => {
  const parsed = Number(process.env.RGA_HOURLY_LIMIT ?? 60);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 60;
})();
const USER_HOURLY_LIMIT = (() => {
  const parsed = Number(process.env.RGA_USER_HOURLY_LIMIT ?? 20);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 20;
})();
const userUsage = new Map();

function chargeUser(username) {
  const now = Date.now();
  const state = userUsage.get(username) || { start: now, count: 0 };
  if (now - state.start > 3_600_000) {
    state.start = now;
    state.count = 0;
  }
  if (state.count >= USER_HOURLY_LIMIT) return false;
  state.count += 1;
  userUsage.set(username, state);
  return true;
}
let windowStart = Date.now();
let windowCount = 0;
let inflight = 0;
let extracting = 0;
const MAX_EXTRACT = 2;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2"
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  });
  res.end(payload);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("That request is too large."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function serveFile(res, base, rel) {
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const target = path.join(base, safe);
  if (!target.startsWith(base)) return sendError(res, 403, "Forbidden");
  try {
    const data = await fs.readFile(target);
    const type = TYPES[path.extname(target).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "content-length": data.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    });
    res.end(data);
  } catch {
    sendError(res, 404, "Not found");
  }
}

async function handleResumeText(req, res) {
  if (extracting >= MAX_EXTRACT) {
    res.setHeader("retry-after", "5");
    return sendError(res, 429, "Two files are already being read. Try again in a moment.");
  }
  extracting += 1;
  try {
    const type = String(req.headers["content-type"] || "");
    if (!type.startsWith("multipart/form-data")) {
      return sendError(res, 415, "Send the form as multipart/form-data.");
    }
    const raw = await readBody(req);
    const form = await new Response(raw, { headers: { "content-type": type } }).formData();
    const file = form.get("resume");
    if (!file || typeof file === "string" || !file.size) {
      return sendError(res, 400, "Choose a resume file.");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const out = await extractResume(buffer, file.name || "resume.pdf");
    return sendJson(res, 200, { name: out.name, text: out.text });
  } catch (err) {
    if (err instanceof ExtractError) return sendError(res, 400, err.message);
    if (err.status) return sendError(res, err.status, err.message);
    console.error("resume text failed:", err);
    return sendError(res, 500, "Could not read that file.");
  } finally {
    extracting -= 1;
  }
}

async function handleScoutSpeech(req, res, speak) {
  const type = String(req.headers["content-type"] || "").split(";")[0].trim();
  if (type !== "application/json") return sendError(res, 415, "Send a JSON body.");
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_SPEECH_BODY)).toString("utf8"));
  } catch (err) {
    if (err.status) return sendError(res, err.status, err.message);
    return sendError(res, 400, "Send the text to speak.");
  }
  try {
    const wav = await speak(body?.text);
    res.writeHead(200, {
      "content-type": "audio/wav",
      "content-length": wav.length,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff"
    });
    return res.end(wav);
  } catch (err) {
    if (err?.status) {
      if (err.retryAfter) res.setHeader("retry-after", String(err.retryAfter));
      return sendError(res, err.status, err.message);
    }
    console.error("scout speech failed:", err);
    return sendError(res, 503, "Scout's voice is unavailable right now. Try again.");
  }
}

async function handleAnalyze(req, res) {
  const username = sessionUser(cookiesOf(req).rga_session) || "";
  if (inflight >= MAX_INFLIGHT) {
    res.setHeader("retry-after", "5");
    return sendError(res, 429, "Four analyses are already running. Try again in a moment.");
  }
  if (Date.now() - windowStart > 3_600_000) {
    windowStart = Date.now();
    windowCount = 0;
  }
  if (windowCount >= HOURLY_LIMIT) {
    res.setHeader("retry-after", "600");
    return sendError(res, 429, "The hourly analysis limit is reached. Try again later.");
  }
  const type = String(req.headers["content-type"] || "");
  if (!type.startsWith("multipart/form-data")) {
    return sendError(res, 415, "Send the form as multipart/form-data.");
  }
  inflight += 1;
  try {
    const raw = await readBody(req);
    const form = await new Response(raw, { headers: { "content-type": type } }).formData();

    const jobUrl = String(form.get("jobUrl") || "").trim();
    const jobText = String(form.get("jobText") || "");
    const pastedResume = String(form.get("resumeText") || "");
    const file = form.get("resume");

    let resume = null;
    if (file && typeof file !== "string" && file.size > 0) {
      if (extracting >= MAX_EXTRACT) {
        res.setHeader("retry-after", "5");
        throw Object.assign(new Error("Two files are already being read. Try again in a moment."), { status: 429 });
      }
      extracting += 1;
      try {
        const buffer = Buffer.from(await file.arrayBuffer());
        resume = await extractResume(buffer, file.name || "resume.pdf");
      } finally {
        extracting -= 1;
      }
    } else if (pastedResume.trim().length >= 80) {
      resume = { text: pastedResume.trim(), name: "pasted resume" };
    } else {
      throw Object.assign(new Error("Attach a resume file (PDF, DOCX, TXT or MD)."), { status: 400 });
    }

    const job = await loadJob({ url: jobUrl, text: jobText });
    // The quota is charged only for a request that reached the model.
    if (username && !chargeUser(username)) {
      res.setHeader("retry-after", "600");
      return sendError(res, 429, "Your hourly analysis limit is reached. Try again later.");
    }
    windowCount += 1;
    const analysis = await analyze({ resumeText: resume.text, resumeName: resume.name, job });
    if (username) analysis.owner = username;
    await saveRun(analysis);
    sendJson(res, 200, analysis);
  } catch (err) {
    const known = err instanceof ExtractError || err instanceof JobError || err instanceof LlmError || err instanceof ModelError;
    const status = err.status || (known ? 400 : 500);
    if (!known) console.error("analyze failed:", err);
    sendError(res, status, err.message || "Analysis failed.");
  } finally {
    inflight -= 1;
  }
}

const PUBLIC_PATHS = [/^\/login$/, /^\/signup$/, /^\/welcome$/, /^\/welcome\.css$/, /^\/scout\.webp$/, /^\/styles\.css$/, /^\/app\.js$/, /^\/favicon\.svg$/, /^\/fonts\//, /^\/api\/health$/, /^\/fixtures\//];

function cookiesOf(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) out[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return out;
}

function clientIp(req) {
  const forwarded = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket.remoteAddress || "unknown";
}

function sessionCookie(req, token) {
  const secure = req.socket.encrypted || String(req.headers["x-forwarded-proto"] || "").includes("https");
  return `rga_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? "; Secure" : ""}`;
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  if (tooManyAttempts(ip)) return sendError(res, 429, "Too many attempts. Wait ten minutes.");
  const raw = await readBody(req);
  if (raw.length > 2048) return sendError(res, 413, "Too large.");
  const form = new URLSearchParams(raw.toString("utf8"));
  const username = String(form.get("username") || "").trim();
  const password = String(form.get("password") || "");
  if (!verifyUser(username, password)) {
    recordFailure(ip);
    await new Promise((r) => setTimeout(r, 300));
    res.writeHead(303, { location: "/login?e=1", "cache-control": "no-store" });
    return res.end();
  }
  clearAttempts(ip);
  res.writeHead(303, {
    location: "/",
    "set-cookie": sessionCookie(req, createSession(username)),
    "cache-control": "no-store"
  });
  res.end();
}

async function handleSignup(req, res) {
  const ip = clientIp(req);
  if (tooManyAttempts(ip)) return sendError(res, 429, "Too many attempts. Wait ten minutes.");
  const raw = await readBody(req);
  if (raw.length > 4096) return sendError(res, 413, "Too large.");
  const form = new URLSearchParams(raw.toString("utf8"));
  if (!signupAllowed(String(form.get("code") || ""))) {
    recordFailure(ip);
    res.writeHead(303, { location: "/signup?e=code", "cache-control": "no-store" });
    return res.end();
  }
  const result = createUser(form.get("username"), form.get("password"));
  if (!result.ok) {
    recordFailure(ip);
    if (result.code === "taken") {
      res.writeHead(303, { location: "/signup?e=exists", "cache-control": "no-store" });
    } else {
      const kept = encodeURIComponent(String(form.get("username") || "").trim().slice(0, 64));
      res.writeHead(303, { location: `/signup?e=${result.code}&u=${kept}`, "cache-control": "no-store" });
    }
    return res.end();
  }
  clearAttempts(ip);
  res.writeHead(303, {
    location: "/",
    "set-cookie": sessionCookie(req, createSession(result.username)),
    "cache-control": "no-store"
  });
  res.end();
}

export function createServer(options = {}) {
  // The options are test seams: production calls createServer() with nothing.
  const chat = options.chat;
  const speech = options.speech || createScoutSpeech();
  const coachRoot = options.coachDir || COACH_DIR;
  const readAnalysis = options.readAnalysis || readRun;
  const coachLimit =
    Number.isFinite(options.coachLimit) && options.coachLimit > 0 ? Math.floor(options.coachLimit) : COACH_HOURLY_LIMIT;
  let coachWindow = { start: Date.now(), count: 0 };
  let coachInflight = 0;
  const coachingRuns = new Set();

  function chargeCoach() {
    const now = Date.now();
    if (now - coachWindow.start > 3_600_000) coachWindow = { start: now, count: 0 };
    if (coachWindow.count >= coachLimit) throw new CoachError("The hourly coaching limit is reached. Try again later.", 429);
    coachWindow.count += 1;
  }

  async function handleScout(req, res) {
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
      return sendError(res, 415, "Send a JSON body.");
    }
    let body;
    try {
      body = JSON.parse(await readBody(req, 128 * 1024));
    } catch (err) {
      return sendError(res, err.status || 400, "Could not read this conversation.");
    }
    const opening = body?.opening === true;
    if (!validScoutTurns(body?.turns, opening) || (body.runId != null && typeof body.runId !== "string")) {
      return sendError(res, 400, "Send a message of up to 2,000 characters.");
    }
    const owner = sessionUser(cookiesOf(req).rga_session) || "";
    const report = body.runId ? await readAnalysis(body.runId, owner) : null;
    if (body.runId && !report) return sendError(res, 404, "This report is unavailable. Open another report to continue.");
    if (coachInflight >= MAX_COACH_INFLIGHT) return sendError(res, 429, "Scout is busy. Send your message again in a moment.");
    try { chargeCoach(); } catch (err) { return sendError(res, err.status, err.message); }
    coachInflight++;
    try {
      return sendJson(res, 200, { reply: await replyAsScout(body.turns, report, chat, opening) });
    } catch (err) {
      return sendError(res, err.status === 504 ? 504 : 502, "Scout couldn’t reply. Your message is ready to send again.");
    } finally {
      coachInflight--;
    }
  }

  async function handleCoach(req, res, action) {
    const device = req.headers["x-coach-workspace"];
    if (typeof device !== "string" || !/^[a-f0-9]{32}$/.test(device)) {
      return sendError(res, 400, "Open the coach from your private workspace.");
    }
    const coachDir = path.join(coachRoot, device);
    try {
      if (action === "get") {
        const runId = new URL(req.url, "http://localhost").searchParams.get("run") || "";
        return sendJson(res, 200, { session: await readCoachSession(runId, coachDir) });
      }
      if (coachInflight >= MAX_COACH_INFLIGHT) {
        res.setHeader("retry-after", "5");
        return sendError(res, 429, "Two coaching turns are already running. Try again in a moment.");
      }
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
        return sendError(res, 415, "Send a JSON body.");
      }
      const raw = await readBody(req, MAX_COACH_BODY);
      let body;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        throw new CoachError("Send a JSON object.");
      }
      const runId = String(body?.runId || "");
      const analysis = await readAnalysis(runId);
      if (!analysis) return sendError(res, 404, "No such analysis. Run the analysis again first.");

      if (coachingRuns.has(runId)) return sendError(res, 409, "Another turn is in progress for this report.");
      coachingRuns.add(runId);
      coachInflight += 1;
      try {
        let session = await readCoachSession(runId, coachDir);
        if (action === "start") {
          if (!session) {
            chargeCoach();
            session = await startSession(analysis, { chat });
            if (!session) {
              return sendJson(res, 200, { session: null, error: "No skill gap in this report can be closed with a bullet." });
            }
          } else {
            session = stopSession(session, false);
          }
        } else if (!session) {
          return sendError(res, 409, "Start the guided revision first.");
        } else if (action === "next") {
          if (!session.finished) {
            chargeCoach();
            session = await nextSession(analysis, session, { chat });
          }
        } else if (action === "answer") {
          if (body.branch !== "none") chargeCoach();
          session = await answerSession(analysis, session, body, { chat });
        } else if (action === "approve") {
          if (body.approved === true) chargeCoach();
          session = await approveSession(analysis, session, body, { chat });
        } else if (action === "stop") {
          session = stopSession(session, true);
        }
        await saveCoachSession(session, coachDir);
        return sendJson(res, 200, { session });
      } finally {
        coachingRuns.delete(runId);
        coachInflight -= 1;
      }
    } catch (err) {
      if (err instanceof CoachError) {
        if (err.status === 429) res.setHeader("retry-after", "600");
        return sendError(res, err.status, err.message);
      }
      if (err?.status) return sendError(res, err.status, err.message);
      throw err;
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === "GET" && pathname === "/login") {
        return serveFile(res, PUBLIC, "login.html");
      }
      if (req.method === "POST" && pathname === "/login") {
        return await handleLogin(req, res);
      }
      if (req.method === "GET" && pathname === "/signup") {
        return serveFile(res, PUBLIC, "signup.html");
      }
      if (req.method === "POST" && pathname === "/signup") {
        return await handleSignup(req, res);
      }
      if (req.method === "POST" && pathname === "/logout") {
        destroySession(cookiesOf(req).rga_session);
        res.writeHead(303, {
          location: "/login",
          "set-cookie": "rga_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax",
          "cache-control": "no-store"
        });
        return res.end();
      }
      if (passwordRequired() && !PUBLIC_PATHS.some((re) => re.test(pathname)) && !validSession(cookiesOf(req).rga_session)) {
        if (pathname === "/") return serveFile(res, PUBLIC, "welcome.html");
        if (pathname.startsWith("/api/")) return sendError(res, 401, "Sign in first.");
        res.writeHead(302, { location: "/login", "cache-control": "no-store" });
        return res.end();
      }

      if (req.method === "GET" && pathname === "/api/health") {
        const cfg = getConfig();
        return sendJson(res, 200, {
          ok: true,
          model: cfg.model,
          baseUrl: cfg.baseUrl,
          hasKey: Boolean(cfg.apiKey),
          allowLocalFetch: cfg.allowLocalFetch,
          auth: passwordRequired()
        });
      }
      if (req.method === "GET" && pathname === "/api/me") {
        return sendJson(res, 200, { username: sessionUser(cookiesOf(req).rga_session) });
      }
      if (req.method === "POST" && pathname === "/api/resume/text") return await handleResumeText(req, res);
      if (req.method === "POST" && pathname === "/api/analyze") return await handleAnalyze(req, res);
      if (req.method === "POST" && pathname === "/api/scout") return await handleScout(req, res);
      if (req.method === "POST" && pathname === "/api/scout/speech") return await handleScoutSpeech(req, res, speech);
      if (pathname === "/api/coach" && req.method === "GET") return await handleCoach(req, res, "get");
      if (req.method === "POST" && pathname.startsWith("/api/coach/")) {
        const action = pathname.slice("/api/coach/".length);
        if (["start", "answer", "approve", "stop", "next"].includes(action)) return await handleCoach(req, res, action);
      }
      if (req.method === "GET" && pathname.startsWith("/api/runs/")) {
        const username = sessionUser(cookiesOf(req).rga_session) || "";
        const run = await readRun(pathname.slice("/api/runs/".length), username);
        return run ? sendJson(res, 200, run) : sendError(res, 404, "No such run");
      }
      if (req.method === "GET" && pathname.startsWith("/fixtures/")) {
        return serveFile(res, FIXTURES, pathname.slice("/fixtures/".length));
      }
      if (req.method === "GET") {
        if (pathname === "/capture") return serveFile(res, PUBLIC, "capture.html");
        if (pathname === "/welcome") return serveFile(res, PUBLIC, "welcome.html");
        if (pathname === "/profile") return serveFile(res, PUBLIC, "profile.html");
        if (pathname === "/") return serveFile(res, PUBLIC, "index.html");
        return serveFile(res, PUBLIC, pathname.slice(1));
      }
      sendError(res, 405, "Method not allowed");
    } catch (err) {
      if (!res.headersSent && (err instanceof URIError || err?.code === "ERR_INVALID_URL")) {
        return sendError(res, 400, "Bad request path.");
      }
      console.error("request failed:", err);
      if (!res.headersSent) sendError(res, 500, "Server error.");
      else res.end();
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cfg = getConfig();
  if (process.env.RGA_REQUIRE_AUTH === "1" && !passwordRequired()) {
    console.error("RGA_REQUIRE_AUTH=1 but RGA_PASSWORD is empty. Refusing to start.");
    process.exit(1);
  }
  createServer().listen(cfg.port, "127.0.0.1", () => {
    console.log(`resume-gap-agent listening on http://127.0.0.1:${cfg.port}`);
    console.log(passwordRequired() ? "password required" : "no password set: loopback only");
    if (!cfg.apiKey) console.warn("No API key found. Set EXPERIENTIAL_API_KEY.");
  });
}
