import test from "node:test";
import assert from "node:assert/strict";
import { HEADINGS, splitSections, joinSections } from "../public/sections.js";

const RESUME = `AHMAD IRFAN
ahmad@example.com | +60 12-345 6789

SUMMARY
Backend engineer with six years building payment systems.

EXPERIENCE
Senior Engineer, PayFlow (2022 - present)
- Led migration of 40 services from PHP to Node.js

SKILLS
Node.js, TypeScript, SQL, Docker

EDUCATION
BSc Computer Science, Universiti Malaya, 2016`;

test("HEADINGS are lowercase section names", () => {
  assert.ok(HEADINGS.includes("experience"));
  assert.ok(HEADINGS.includes("work experience"));
  assert.ok(HEADINGS.includes("education"));
  assert.equal(new Set(HEADINGS).size, HEADINGS.length);
});

test("splits a realistic resume into header plus four sections", () => {
  const sections = splitSections(RESUME);
  assert.deepEqual(
    sections.map((s) => s.heading),
    ["header", "summary", "experience", "skills", "education"],
  );
  assert.equal(sections[0].body, "AHMAD IRFAN\nahmad@example.com | +60 12-345 6789");
  assert.equal(sections[1].body, "Backend engineer with six years building payment systems.");
  assert.equal(
    sections[2].body,
    "Senior Engineer, PayFlow (2022 - present)\n- Led migration of 40 services from PHP to Node.js",
  );
  assert.equal(sections[3].body, "Node.js, TypeScript, SQL, Docker");
});

test("recognises multi-word headings and CRLF input", () => {
  const sections = splitSections("WORK EXPERIENCE\r\nDid work.\r\n");
  assert.equal(sections.length, 1);
  assert.equal(sections[0].heading, "work experience");
  assert.equal(sections[0].body, "Did work.");
});

test("a line longer than 40 characters is never a heading", () => {
  const line = "EXPERIENCE: Senior backend engineer at PayFlow leading four teams";
  assert.ok(line.length > 40);
  const sections = splitSections(`${line}\n\nBuilt payments.`);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].heading, "resume");
  assert.ok(sections[0].body.includes(line));
});

test("text with no headings becomes one resume section", () => {
  const sections = splitSections("Just a paragraph.\nA second line.");
  assert.deepEqual(sections, [{ heading: "resume", body: "Just a paragraph.\nA second line." }]);
});

test("a heading with no body is kept as an empty section", () => {
  const sections = splitSections("SUMMARY\n\nEXPERIENCE\nDid work.");
  assert.deepEqual(sections.map((s) => s.heading), ["summary", "experience"]);
  assert.equal(sections[0].body, "");
  assert.equal(sections[1].body, "Did work.");
});

test("colon style headings are recognised", () => {
  const sections = splitSections("Skills:\nNode.js\n\nEducation:\nBSc");
  assert.deepEqual(sections.map((s) => s.heading), ["skills", "education"]);
  assert.equal(sections[0].body, "Node.js");
});

test("internal blank lines survive, edge blank lines do not", () => {
  const sections = splitSections("\n\nSUMMARY\n\n\nLine one.\n\nLine two.\n\n\nEXPERIENCE\nWork.\n\n");
  assert.equal(sections[0].heading, "summary");
  assert.equal(sections[0].body, "Line one.\n\nLine two.");
});

test("join emits uppercase headings and one blank line between sections", () => {
  const out = joinSections([
    { heading: "header", body: "AHMAD IRFAN" },
    { heading: "summary", body: "A." },
    { heading: "work experience", body: "B." },
    { heading: "skills", body: "" },
  ]);
  assert.equal(out, "AHMAD IRFAN\n\nSUMMARY\nA.\n\nWORK EXPERIENCE\nB.\n\nSKILLS");
});

test("round trip keeps every original non-empty line", () => {
  const out = joinSections(splitSections(RESUME));
  for (const line of RESUME.split("\n").filter((l) => l.trim())) {
    assert.ok(out.includes(line), `missing line: ${line}`);
  }
  assert.deepEqual(splitSections(out), splitSections(RESUME));
});

test("common labels map onto one canonical heading", () => {
  const sections = splitSections(`TECHNICAL SKILLS
Node.js

CO-CURRICULAR ACTIVITIES
Chess club

WORK HISTORY
Did work.

CONTACT INFORMATION
ahmad@example.com

ACHIEVEMENTS
Dean's List

RELEVANT COURSEWORK
Databases`);
  assert.deepEqual(
    sections.map((s) => s.heading),
    ["skills", "extracurricular", "work experience", "contact", "achievements", "courses"],
  );
});

test("a heading at the very top leaves no header section", () => {
  const sections = splitSections("EXTRACURRICULAR ACTIVITIES\nChess club\n\nEDUCATION\nBSc");
  assert.deepEqual(sections.map((s) => s.heading), ["extracurricular", "education"]);
  assert.equal(sections[0].body, "Chess club");
});

test("repeated headings stay separate sections in document order", () => {
  const sections = splitSections("SKILLS\nA\n\nEXPERIENCE\nB\n\nSKILLS\nC");
  assert.deepEqual(sections.map((s) => s.heading), ["skills", "experience", "skills"]);
  assert.deepEqual(sections.map((s) => s.body), ["A", "B", "C"]);
});

test("unknown headings and their content survive a round trip in place", () => {
  const input = "SKILLS\nA\n\nAWARDS RECEIVED BY THE DEPARTMENT\nDean's List\n\nEDUCATION\nBSc";
  const out = joinSections(splitSections(input));
  assert.ok(out.includes("AWARDS RECEIVED BY THE DEPARTMENT"), out);
  assert.ok(out.includes("Dean's List"), out);
  assert.equal(out.indexOf("Dean's List") < out.indexOf("EDUCATION"), true);
});
