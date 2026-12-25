import test from "node:test";
import assert from "node:assert/strict";
import { fitFromRequirements, verdictFor, clampImportance } from "../src/score.mjs";

test("weighted score with literal expected value", () => {
  const reqs = [
    { importance: 5, status: "met" },
    { importance: 3, status: "partial" },
    { importance: 2, status: "missing" }
  ];
  assert.deepEqual(fitFromRequirements(reqs), {
    score: 65,
    verdict: "competitive",
    met: 1,
    partial: 1,
    missing: 1
  });
});

test("all met is 100", () => {
  assert.equal(fitFromRequirements([{ importance: 4, status: "met" }]).score, 100);
});

test("all missing is 0", () => {
  assert.equal(fitFromRequirements([{ importance: 5, status: "missing" }]).score, 0);
});

test("empty requirements cannot score", () => {
  assert.equal(fitFromRequirements([]).score, 0);
  assert.equal(fitFromRequirements(null).score, 0);
});

test("unknown status counts as missing", () => {
  assert.equal(fitFromRequirements([{ importance: 5, status: "unknown" }]).score, 0);
});

test("importance is clamped to 1..5", () => {
  assert.equal(clampImportance(0), 1);
  assert.equal(clampImportance(9), 5);
  assert.equal(clampImportance("3"), 3);
  assert.equal(clampImportance("abc"), 3);
});

test("verdict thresholds", () => {
  assert.equal(verdictFor(80), "strong");
  assert.equal(verdictFor(79), "competitive");
  assert.equal(verdictFor(60), "competitive");
  assert.equal(verdictFor(40), "stretch");
  assert.equal(verdictFor(39), "not_yet");
});
