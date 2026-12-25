import { splitSections, headingOf } from "./sections.js";

const CONTACT = /(@|https?:\/\/|www\.|\+?\d[\d\s().-]{7,}\d)/i;
const HEADLINE = /\b(engineer|developer|analyst|manager|designer|scientist|consultant|architect|administrator|specialist|lead|intern|internship|student|undergraduate|graduate|executive|officer|technician|tutor|teacher|accountant|coordinator|associate)\b/i;
const LOCATION = /\b(?:Kuala Lumpur|Selangor|Penang|Johor|Melaka|Perak|Sabah|Sarawak|Malaysia|Singapore|Jakarta|Manila|Bangkok|Remote)\b/i;
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

// "Curriculum Vitae" and friends sit above the name often enough to be
// mistaken for one.
const NOT_NAME = /\b(curriculum vitae|resume|résumé|cv|summary|profile|objective|contact|details|references?)\b/i;
const NOT_NAME_PLACE = /\b(university|universiti|college|school|institute|polytechnic|academy|bachelor|bsc|msc|mba|diploma|foundation|matriculation|degree|gpa|cgpa|semester|internship)\b/i;
const NAME_SHAPE = /^[\p{L}][\p{L}\s.'’\-()]*$/u;
const EMAIL = /[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d \t().-]{7,}\d/g;
// Lookbehind keeps the bare-domain branch from re-matching a scheme'd URL or
// the domain half of an email address.
const LINK = /(?:https?:\/\/|www\.)[^\s<>"'()\]]+|(?<![\w@./-])[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|my|co|me|ai|app|xyz|info|edu|so)(?:\/[^\s<>"'()\]]*)?/gi;
const YEAR_RANGE = /^\d{4}\s*[-–]\s*\d{4}$/;

function titleCase(value) {
  if (!value || value !== value.toUpperCase()) return value;
  return value.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

// A body line that is an all-caps phrase with a function word ("AWARDS
// RECEIVED BY THE DEPARTMENT") is an unrecognised section label that fell into
// the previous section, not a skill. Real skills keep their normal casing.
const SECTION_LABEL = /^(?=.*\b(?:THE|OF|BY|AND|FOR|WITH|TO|IN|AT|ON)\b)[^a-z]+$/;

function unique(values) {
  const seen = new Set();
  const kept = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(value);
  }
  return kept;
}

function trimEnd(value) {
  return value.replace(/[.,;:]+$/, "").trim();
}

// A name is the one short, plain, letters-only line in the header block. Every
// other shape (heading, contact, list, date, institution, job title) is a
// header line that is not a name, so a resume that starts with a heading or
// with contact details yields no name instead of a wrong one.
function nameCandidate(line) {
  const head = line.replace(/^[-*•·]\s*/, "").split("|")[0].trim();
  const value = head.replace(/^(?:full\s+)?name\s*:\s*/i, "").replace(/[\s,;]+$/, "").trim();
  if (value.length < 3 || value.length > 60) return "";
  if (headingOf(value)) return "";
  if (/[0-9@&|<>,]/.test(value)) return "";
  if (HEADLINE.test(value) || LOCATION.test(value)) return "";
  if (NOT_NAME.test(value) || NOT_NAME_PLACE.test(value)) return "";
  if (value.split(/\s+/).length > 5) return "";
  // Malaysian resumes write "a/l" and "a/p" for bin/binti.
  const shape = value.replace(/\b[ap]\/[lp]\b/gi, " ");
  if (shape.includes("/")) return "";
  if (!NAME_SHAPE.test(shape)) return "";
  return value;
}

export function resumeDetails(text) {
  const source = String(text || "").replace(/\r\n/g, "\n");
  const sections = splitSections(source);
  const header = sections.find((section) => section.heading === "header")?.body
    ?? (sections.length === 1 && sections[0].heading === "resume" ? sections[0].body : "");
  const lines = header.split("\n").map((line) => line.trim()).filter(Boolean);

  const nameLine = lines.map(nameCandidate).find(Boolean) || "";

  const headlineLine = lines
    .filter((line) => line !== nameLine)
    .flatMap((line) => line.split("|").map((part) => part.trim()))
    .find((part) => part && part !== nameLine && HEADLINE.test(part) && !CONTACT.test(part)) || "";

  const location = (header.match(LOCATION) || [])[0] || "";

  const numericYears = [...source.matchAll(/\b(\d{1,2})\+?\s*years?\b/gi)].map((match) => Number(match[1]));
  const wordYears = [...source.matchAll(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\b/gi)]
    .map((match) => NUMBER_WORDS[match[1].toLowerCase()]);
  const years = Math.max(0, ...numericYears, ...wordYears) || null;

  // Every skills section, in document order: a resume that repeats a heading
  // keeps both blocks rather than dropping the second.
  const skills = unique(
    sections
      .filter((section) => section.heading === "skills")
      .flatMap((section) => {
        const lines = section.body.split("\n");
        const nextHeading = lines.findIndex(line => SECTION_LABEL.test(line.trim()));
        return (nextHeading < 0 ? lines : lines.slice(0, nextHeading)).flatMap(line => line.split(/[,;|•·]/));
      })
      .map((skill) => skill.replace(/^[-*•·]\s*/, "").trim())
      .filter((skill) => skill.length > 0)
  );

  const education = sections
    .filter((section) => section.heading === "education")
    .flatMap((section) => section.body.split("\n").map((line) => line.trim()).filter(Boolean))
    .join(", ");

  const emails = unique([...source.matchAll(EMAIL)].map((match) => trimEnd(match[0]).toLowerCase()).filter(Boolean));
  const phones = unique(
    [...source.matchAll(PHONE)]
      .map((match) => match[0].trim().replace(/\s+/g, " "))
      .filter((value) => !YEAR_RANGE.test(value))
      .filter((value) => {
        const digits = value.replace(/\D/g, "");
        return digits.length >= 9 && digits.length <= 15;
      })
  );
  const links = unique([...source.matchAll(LINK)].map((match) => trimEnd(match[0])));

  return {
    displayName: titleCase(nameLine),
    headline: headlineLine,
    location,
    years,
    skills,
    education,
    emails,
    phones,
    links
  };
}
