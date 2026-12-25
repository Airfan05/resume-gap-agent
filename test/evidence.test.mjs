import test from "node:test";
import assert from "node:assert/strict";
import { findEvidenceSpans } from "../src/evidence.mjs";

const RESUME = `Ahmad Irfan
Backend engineer, Kuala Lumpur
Available from January 2027 for up to six months.
Built REST APIs in Node.js serving 4 million requests.
Migrated 11 services from virtual machines to Docker containers.
Designed PostgreSQL schemas for usage reporting.`;

test("finds the line with the strongest overlap", () => {
  const spans = findEvidenceSpans(RESUME, "Node.js APIs", 1);
  assert.deepEqual(spans, ["Built REST APIs in Node.js serving 4 million requests."]);
});

test("finds an availability line for a logistics requirement", () => {
  const spans = findEvidenceSpans(RESUME, "Internship duration starting January", 1);
  assert.deepEqual(spans, ["Available from January 2027 for up to six months."]);
});

test("stops tokens do not create false matches", () => {
  assert.deepEqual(findEvidenceSpans(RESUME, "Strong experience with the required work", 2), []);
});

test("limits the number of spans and keeps exact text", () => {
  const spans = findEvidenceSpans(RESUME, "Docker services migration", 2);
  assert.equal(spans.length, 1);
  assert.match(spans[0], /Docker containers/);
});

test("alias and short skill lines are found for a requirement", () => {
  const resume = "Ran EKS clusters in production.\nBuilt SQL reports for inventory.";
  assert.deepEqual(findEvidenceSpans(resume, "Container orchestration", 2, "Kubernetes"), ["Ran EKS clusters in production."]);
  assert.deepEqual(findEvidenceSpans(resume, "Strong data queries", 1, "SQL"), ["Built SQL reports for inventory."]);
});
