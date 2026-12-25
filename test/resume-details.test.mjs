import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resumeDetails } from "../public/resume-details.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = fs.readFileSync(path.join(ROOT, "fixtures", "resume.txt"), "utf8");

test("reads the fixture resume into profile facts", () => {
  const details = resumeDetails(FIXTURE);
  assert.equal(details.displayName, "Ahmad Irfan");
  assert.match(details.headline, /Backend engineer/i);
  assert.equal(details.location, "Kuala Lumpur");
  assert.equal(details.years, 5);
  assert.ok(details.skills.includes("Node.js"), details.skills.join(", "));
  assert.ok(details.skills.includes("PostgreSQL"), details.skills.join(", "));
  assert.match(details.education, /Universiti Malaya/);
});

test("survives a resume with no sections", () => {
  const details = resumeDetails("Ahmad Irfan\nBackend engineer\nKuala Lumpur\nNode.js, SQL");
  assert.equal(details.displayName, "Ahmad Irfan");
  assert.equal(details.location, "Kuala Lumpur");
  assert.deepEqual(details.skills, []);
  assert.equal(details.education, "");
});

test("title-cases an all-caps name and ignores contact lines", () => {
  const details = resumeDetails("AHMAD IRFAN\nahmad@example.com\nBackend engineer\nKuala Lumpur");
  assert.equal(details.displayName, "Ahmad Irfan");
  assert.equal(details.headline, "Backend engineer");
});

test("picks the strongest years figure", () => {
  const details = resumeDetails("Ahmad\nEngineer\n3 years at one company, 7+ years in total.");
  assert.equal(details.years, 7);
});

const STUDENT_HEADER_FIRST = `NUR AISYAH BINTI ZAKARIA
Software Engineering Student
aisyah.zakaria@example.com | +60 12-345 6789 | linkedin.com/in/aisyahzakaria

EDUCATION
BSc (Hons) Software Engineering, Universiti Teknologi Malaysia, 2022 - 2026
CGPA 3.72 / 4.00

TECHNICAL SKILLS
Java, Python, SQL
Git, Docker

CO-CURRICULAR ACTIVITIES
Secretary, Computer Science Society (2024 - 2025)
Volunteer tutor, Rumah Ilmu (2023)

EXPERIENCE
Software Engineering Intern, PayFlow (Jun 2025 - Aug 2025)
- Wrote integration tests for the payments API.`;

test("reads a header-first student CV, aliases included", () => {
  const details = resumeDetails(STUDENT_HEADER_FIRST);
  assert.equal(details.displayName, "Nur Aisyah Binti Zakaria");
  assert.equal(details.headline, "Software Engineering Student");
  assert.deepEqual(details.emails, ["aisyah.zakaria@example.com"]);
  assert.deepEqual(details.phones, ["+60 12-345 6789"]);
  assert.deepEqual(details.links, ["linkedin.com/in/aisyahzakaria"]);
  assert.deepEqual(details.skills, ["Java", "Python", "SQL", "Git", "Docker"]);
  assert.match(details.education, /Universiti Teknologi Malaysia/);
  assert.match(details.education, /CGPA 3\.72/);
});

test("a CV that starts with a heading is not named after the heading", () => {
  const details = resumeDetails(`EXTRACURRICULAR ACTIVITIES
- Volunteer tutor, Rumah Ilmu (2023 - 2024)
- Secretary, Computer Science Society

EDUCATION
BSc Computer Science, Universiti Malaya, 2021 - 2025

SKILLS
Python, SQL, Git`);
  assert.equal(details.displayName, "");
  assert.equal(details.headline, "");
  assert.equal(details.education, "BSc Computer Science, Universiti Malaya, 2021 - 2025");
  assert.deepEqual(details.skills, ["Python", "SQL", "Git"]);
});

test("neither a heading nor a skill list becomes the name", () => {
  const details = resumeDetails(`SKILLS
Python, SQL, Docker, Git

EDUCATION
Diploma in Computer Science, Politeknik Johor`);
  assert.equal(details.displayName, "");
});

test("a document label is skipped in favour of the name below it", () => {
  const details = resumeDetails(`CURRICULUM VITAE
MUHAMMAD FARIS BIN OTHMAN
muhammad.faris@example.com

SUMMARY
Final-year student.`);
  assert.equal(details.displayName, "Muhammad Faris Bin Othman");
});

test("keeps every skills block, every education line and unknown content", () => {
  const details = resumeDetails(`AHMAD IRFAN
ahmad@example.com

SKILLS
Python, SQL

CERTIFICATIONS
AWS Cloud Practitioner

SKILLS
Docker, Git

AWARDS RECEIVED BY THE DEPARTMENT
Recognised for academic excellence by the faculty (2024)

EDUCATION
BSc Computer Science, Universiti Malaya
CGPA 3.55 / 4.00`);
  assert.deepEqual(details.skills, ["Python", "SQL", "Docker", "Git"]);
  assert.equal(details.education, "BSc Computer Science, Universiti Malaya, CGPA 3.55 / 4.00");
  assert.equal(details.displayName, "Ahmad Irfan");
  assert.deepEqual(details.emails, ["ahmad@example.com"]);
  assert.deepEqual(details.phones, []);
});

test("contact arrays are empty and the old fields still exist when there is no contact", () => {
  const details = resumeDetails("Ahmad Irfan\nBackend engineer");
  assert.deepEqual(details.emails, []);
  assert.deepEqual(details.phones, []);
  assert.deepEqual(details.links, []);
  assert.equal(typeof details.education, "string");
  assert.equal(details.years, null);
});

test("year ranges in dates are not read as phone numbers", () => {
  const details = resumeDetails("Ahmad Irfan\n2019 - 2022\nPolytechnic Johor");
  assert.deepEqual(details.phones, []);
});
