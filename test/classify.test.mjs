import test from "node:test";
import assert from "node:assert/strict";
import { classifyRequirement, needsCourse, resumeSignals } from "../src/classify.mjs";

test("internship availability and duration are logistics", () => {
  for (const text of [
    "Internship availability",
    "Internship duration: starting January, up to 6 months.",
    "Available from January 2027",
    "Start date: immediate",
    "Must be able to work on-site in Kuala Lumpur",
    "Full-time, hybrid",
    "Valid work authorization or visa",
    "Ability to commit six months beginning January",
    "Six-month commitment from Jan 2027",
    "Remote role"
  ]) {
    assert.equal(classifyRequirement(text), "logistics", text);
  }
});

test("skills that sound like logistics stay skills", () => {
  for (const text of [
    "Hybrid cloud architecture",
    "Experience with hybrid mobile app development (React Native)",
    "High availability design",
    "Shift-left testing",
    "Remote sensing with satellite imagery",
    "Remote procedure calls (gRPC) and protobuf",
    "Integrate Visa and Mastercard payment APIs",
    "Master data management for product catalogues",
    "MS SQL Server administration",
    "Available in the AWS ecosystem",
    "Programming language proficiency in Go",
    "Contract testing"
  ]) {
    assert.equal(classifyRequirement(text), "skill", text);
  }
});

test("location, citizenship and contract conditions are logistics", () => {
  for (const text of [
    "Location: Kuala Lumpur, Malaysia",
    "Must be a Malaysian citizen",
    "12-month contract position",
    "Immediate start required",
    "Final-year student in Computer Science",
    "Candidate must possess own laptop"
  ]) {
    assert.equal(classifyRequirement(text), "logistics", text);
  }
});

test("degrees and years of experience are not skills", () => {
  assert.equal(classifyRequirement("Bachelor's degree in Computer Science"), "education");
  assert.equal(classifyRequirement("BS in Computer Science"), "education");
  assert.equal(classifyRequirement("BSc Computer Science"), "education");
  assert.equal(classifyRequirement("5+ years of backend engineering experience"), "experience");
  assert.equal(classifyRequirement("Five years of backend engineering experience"), "experience");
});

test("tools and technologies stay skills", () => {
  for (const text of ["Kubernetes in production", "Strong SQL", "Terraform", "React and TypeScript", "English literature analysis"]) {
    assert.equal(classifyRequirement(text), "skill", text);
  }
});

test("only a skill earns a course", () => {
  assert.equal(needsCourse("skill"), true);
  assert.equal(needsCourse("logistics"), false);
  assert.equal(needsCourse("education"), false);
  assert.equal(needsCourse("experience"), false);
});

test("resume signals surface the availability line and nothing else", () => {
  const resume = [
    "AHMAD IRFAN",
    "Backend engineer",
    "Available from January 2027 for up to six months.",
    "Built REST APIs in Node.js.",
    "BSc Computer Science, 2019."
  ].join("\n");
  assert.deepEqual(resumeSignals(resume), ["Available from January 2027 for up to six months."]);
});

