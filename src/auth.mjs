import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const USERS_FILE = process.env.RGA_USERS_FILE || path.join(ROOT, "data", "users.json");
const SEED_PASSWORD = process.env.RGA_PASSWORD || "";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_AFTER = 5;
const LOCK_MS = 10 * 60 * 1000;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MIN_PASSWORD = 8;
const USERNAME_RE = /^[a-z0-9._-]{3,24}$/i;
const SCRYPT = { N: 16384, r: 8, p: 1 };

const sessions = new Map();
const failures = new Map();
let users = loadUsers();

function loadUsers() {
  try {
    const data = JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
    return new Map((data.users || []).map((user) => [user.username.toLowerCase(), user]));
  } catch {
    return new Map();
  }
}

function saveUsers() {
  fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  const tmp = `${USERS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ users: [...users.values()] }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, USERS_FILE);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32, SCRYPT).toString("hex");
}

function seedAdmin() {
  if (users.size > 0 || !SEED_PASSWORD) return;
  const salt = crypto.randomBytes(16).toString("hex");
  users.set("admin", {
    username: "admin",
    salt,
    hash: hashPassword(SEED_PASSWORD, salt),
    createdAt: new Date().toISOString()
  });
  saveUsers();
}

seedAdmin();

export function safeEqual(a, b) {
  if (!a || !b) return false;
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function passwordRequired() {
  return users.size > 0;
}

export function verifyUser(username, password) {
  const user = users.get(String(username || "").toLowerCase());
  if (!user || !password) return false;
  return safeEqual(hashPassword(password, user.salt), user.hash);
}

export function verifyPassword(password) {
  return verifyUser("admin", password);
}

export function createUser(username, password) {
  const name = String(username || "").trim();
  if (!USERNAME_RE.test(name)) {
    return { ok: false, code: "username", error: "Username must be 3 to 24 characters, letters, numbers, dot, dash or underscore." };
  }
  if (String(password || "").length < MIN_PASSWORD) {
    return { ok: false, code: "password", error: `Password must be at least ${MIN_PASSWORD} characters.` };
  }
  if (users.has(name.toLowerCase())) {
    return { ok: false, code: "taken", error: "That username is taken." };
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const user = { username: name, salt, hash: hashPassword(password, salt), createdAt: new Date().toISOString() };
  users.set(name.toLowerCase(), user);
  saveUsers();
  return { ok: true, username: user.username };
}

export function signupMode() {
  const mode = String(process.env.RGA_SIGNUP || "open").toLowerCase();
  return ["open", "closed", "code"].includes(mode) ? mode : "open";
}

export function signupAllowed(code) {
  const mode = signupMode();
  if (mode === "closed") return false;
  if (mode === "code") return safeEqual(code, process.env.RGA_SIGNUP_CODE || "");
  return true;
}

export function createSession(username = "") {
  const token = crypto.randomBytes(24).toString("base64url");
  sessions.set(token, { username: String(username || ""), expires: Date.now() + SESSION_TTL_MS });
  return token;
}

export function sessionUser(token) {
  if (!token) return "";
  const session = sessions.get(token);
  if (!session) return "";
  if (session.expires < Date.now()) {
    sessions.delete(token);
    return "";
  }
  return session.username || "unknown";
}

export function validSession(token) {
  return Boolean(sessionUser(token));
}

export function destroySession(token) {
  if (token) sessions.delete(token);
}

export function tooManyAttempts(ip) {
  const state = failures.get(ip);
  return Boolean(state?.blockedUntil && state.blockedUntil > Date.now());
}

export function recordFailure(ip) {
  const now = Date.now();
  const state = failures.get(ip) || { count: 0, first: now, blockedUntil: 0 };
  if (now - state.first > FAILURE_WINDOW_MS) {
    state.count = 0;
    state.first = now;
  }
  state.count += 1;
  if (state.count >= LOCK_AFTER) state.blockedUntil = now + LOCK_MS;
  failures.set(ip, state);
}

export function clearAttempts(ip) {
  failures.delete(ip);
}
