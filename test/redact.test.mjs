import test from "node:test";
import assert from "node:assert/strict";
import { redact } from "../src/redact.mjs";

test("removes email addresses", () => {
  assert.equal(redact("Contact: candidate@example.com"), "Contact: [email]");
});

test("removes phone numbers but keeps date ranges", () => {
  const out = redact("2019 - 2021 backend engineer. Call +60 12-345 6789.");
  assert.match(out, /2019 - 2021/);
  assert.doesNotMatch(out, /345/);
  assert.match(out, /\[phone\]/);
});

test("removes profile URLs", () => {
  const out = redact("github.com/ahmad and https://linkedin.com/in/ahmad");
  assert.doesNotMatch(out, /linkedin/);
  assert.doesNotMatch(out, /github\.com/);
});

test("removes long identifier runs", () => {
  assert.equal(redact("IC 900101015533"), "IC [id]");
});

test("keeps ordinary technical text intact", () => {
  const text = "Built REST APIs in Node.js, cut p95 latency 40% on 3 services.";
  assert.equal(redact(text), text);
});

test("handles empty input", () => {
  assert.equal(redact(""), "");
  assert.equal(redact(null), "");
});
