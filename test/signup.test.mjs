import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-signup-users-${process.pid}-${Date.now()}.json`);
process.env.RGA_PASSWORD = "signup-test-pass";
process.env.RGA_SIGNUP = "open";

const { createServer } = await import("../server.mjs");

async function signup(base, username, password) {
  const body = new URLSearchParams({ username, password }).toString();
  return fetch(`${base}/signup`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    redirect: "manual"
  });
}

test("the sign-up form accepts every username its hint allows and names the failing field", async (t) => {
  const server = createServer({ chat: async () => { throw new Error("not used"); } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    fs.rmSync(process.env.RGA_USERS_FILE, { force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const ok = await signup(base, "_ahmad", "long-enough-1");
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/", "a leading underscore is allowed");
  const cookie = (ok.headers.get("set-cookie") || "").split(";")[0];
  const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
  assert.equal(me.username, "_ahmad");

  const badName = await signup(base, "bad user!", "long-enough-1");
  assert.equal(badName.status, 303);
  const badNameLoc = new URL(badName.headers.get("location"), base);
  assert.equal(badNameLoc.searchParams.get("e"), "username");
  assert.equal(badNameLoc.searchParams.get("u"), "bad user!");

  const badPass = await signup(base, ".fresh", "1234567");
  assert.equal(badPass.status, 303);
  const badPassLoc = new URL(badPass.headers.get("location"), base);
  assert.equal(badPassLoc.searchParams.get("e"), "password");
  assert.equal(badPassLoc.searchParams.get("u"), ".fresh");

  const fixed = await signup(base, ".fresh", "12345678");
  assert.equal(fixed.status, 303);
  assert.equal(fixed.headers.get("location"), "/", "the same username works once the password is long enough");

  const taken = await signup(base, "_ahmad", "long-enough-1");
  assert.equal(taken.headers.get("location"), "/signup?e=exists");
});
