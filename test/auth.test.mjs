import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

process.env.RGA_PASSWORD = "test-pass";
process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-auth-test-${process.pid}.json`);
process.env.RGA_SIGNUP = "open";
const auth = await import("../src/auth.mjs");

test("a password is required when one is configured", () => {
  assert.equal(auth.passwordRequired(), true);
  assert.equal(auth.verifyPassword("test-pass"), true);
  assert.equal(auth.verifyPassword("test-pas"), false);
  assert.equal(auth.verifyPassword(""), false);
  assert.equal(auth.verifyPassword(undefined), false);
});

test("username accounts are created, verified and refused when taken", () => {
  const created = auth.createUser("ahmad", "long-enough-1");
  assert.equal(created.ok, true);
  assert.equal(auth.verifyUser("ahmad", "long-enough-1"), true);
  assert.equal(auth.verifyUser("ahmad", "wrong"), false);
  assert.equal(auth.verifyUser("AHMAD", "long-enough-1"), true);
  assert.equal(auth.createUser("ahmad", "another-pass").ok, false);
  assert.equal(auth.createUser("ab", "long-enough-1").ok, false);
  assert.equal(auth.createUser("valid.name", "short").ok, false);
});

test("usernames may start with any allowed character and errors name the field", () => {
  for (const name of ["_ahmad", ".ahmad", "-ahmad", "abc", "a".repeat(24)]) {
    const created = auth.createUser(name, "long-enough-1");
    assert.equal(created.ok, true, `${name}: ${created.error}`);
  }
  const tooLong = auth.createUser("a".repeat(25), "long-enough-1");
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, "username");
  const badChar = auth.createUser("ahmad@x", "long-enough-1");
  assert.equal(badChar.ok, false);
  assert.equal(badChar.code, "username");
  const short = auth.createUser("fresh-name", "1234567");
  assert.equal(short.ok, false);
  assert.equal(short.code, "password");
  const taken = auth.createUser("_ahmad", "long-enough-1");
  assert.equal(taken.ok, false);
  assert.equal(taken.code, "taken");
});

test("sessions are opaque, valid until destroyed, and reject junk", () => {
  const token = auth.createSession("ahmad");
  assert.match(token, /^[A-Za-z0-9_-]{20,}$/);
  assert.notEqual(token, auth.createSession("ahmad"));
  assert.equal(auth.validSession(token), true);
  assert.equal(auth.sessionUser(token), "ahmad");
  auth.destroySession(token);
  assert.equal(auth.validSession(token), false);
  assert.equal(auth.validSession("made-up"), false);
  assert.equal(auth.validSession(""), false);
});

test("five failures lock the address for ten minutes", () => {
  const ip = "203.0.113.9";
  for (let i = 0; i < 4; i += 1) auth.recordFailure(ip);
  assert.equal(auth.tooManyAttempts(ip), false);
  auth.recordFailure(ip);
  assert.equal(auth.tooManyAttempts(ip), true);
  auth.clearAttempts(ip);
  assert.equal(auth.tooManyAttempts(ip), false);
});
