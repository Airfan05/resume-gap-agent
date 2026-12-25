export const HEADINGS = [
  "summary",
  "profile",
  "objective",
  "experience",
  "work experience",
  "employment",
  "projects",
  "skills",
  "education",
  "certifications",
  "awards",
  "achievements",
  "languages",
  "publications",
  "volunteer",
  "extracurricular",
  "activities",
  "leadership",
  "courses",
  "training",
  "research",
  "interests",
  "contact",
  "references",
];

// Real-world labels mapped onto the canonical heading they belong to, so
// callers keep one name per family ("technical skills" and "core skills" are
// both "skills"). Unknown labels are left alone, never rewritten.
const ALIASES = {
  "about": "summary",
  "about me": "summary",
  "professional summary": "summary",
  "career summary": "summary",
  "executive summary": "summary",
  "personal statement": "summary",
  "personal profile": "profile",
  "work history": "work experience",
  "employment history": "employment",
  "professional experience": "work experience",
  "relevant experience": "work experience",
  "project experience": "projects",
  "academic projects": "projects",
  "personal projects": "projects",
  "technical skills": "skills",
  "core skills": "skills",
  "key skills": "skills",
  "core competencies": "skills",
  "competencies": "skills",
  "technologies": "skills",
  "tech stack": "skills",
  "tools": "skills",
  "academic background": "education",
  "academics": "education",
  "certificates": "certifications",
  "certification": "certifications",
  "licenses": "certifications",
  "licences": "certifications",
  "honors": "awards",
  "honours": "awards",
  "accomplishments": "achievements",
  "extra curricular activities": "extracurricular",
  "extracurricular activities": "extracurricular",
  "extracurriculars": "extracurricular",
  "co-curricular": "extracurricular",
  "co-curricular activities": "extracurricular",
  "cocurricular": "extracurricular",
  "co curricular activities": "extracurricular",
  "volunteering": "volunteer",
  "community service": "volunteer",
  "leadership experience": "leadership",
  "positions of responsibility": "leadership",
  "positions held": "leadership",
  "coursework": "courses",
  "relevant coursework": "courses",
  "professional development": "training",
  "research experience": "research",
  "hobbies": "interests",
  "hobbies and interests": "interests",
  "contact information": "contact",
  "contact details": "contact",
  "personal details": "contact",
  "personal information": "contact",
  "referees": "references",
};

const MAX_HEADING = 40;

export function headingOf(line) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed || trimmed.length > MAX_HEADING) return null;
  const bare = trimmed.toLowerCase().replace(/[.:\s]+$/, "").replace(/\s+/g, " ");
  if (HEADINGS.includes(bare)) return bare;
  return Object.hasOwn(ALIASES, bare) ? ALIASES[bare] : null;
}

function trimBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join("\n");
}

export function splitSections(text, preserveHeadings = false) {
  const source = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");

  const parts = [];
  let headerLines = [];
  let current = null;

  for (const line of lines) {
    const heading = headingOf(line);
    if (heading) {
      if (current) parts.push(current);
      current = { heading, label: line.trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      headerLines.push(line);
    }
  }
  if (current) parts.push(current);

  if (parts.length === 0) return [{ heading: "resume", body: source.trim() }];

  const sections = parts.map((part) => ({
    heading: part.heading,
    ...(preserveHeadings ? { label: part.label } : {}),
    body: trimBlankLines(part.lines),
  }));
  const header = trimBlankLines(headerLines);
  if (header) sections.unshift({ heading: "header", body: header });
  return sections;
}

export function joinSections(sections) {
  const blocks = [];
  for (const section of sections ?? []) {
    const heading = String(section.heading ?? "").toLowerCase();
    const body = section.body ?? "";
    if (heading === "header" || heading === "resume") {
      if (body) blocks.push(body);
    } else {
      const title = section.label || heading.toUpperCase();
      blocks.push(body ? `${title}\n${body}` : title);
    }
  }
  return blocks.join("\n\n");
}
