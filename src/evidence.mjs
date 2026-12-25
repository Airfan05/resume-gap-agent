import { skillAliases } from "./courses.mjs";

const STOP = new Set([
  "with", "that", "this", "from", "have", "will", "your", "their", "them",
  "they", "must", "should", "able", "work", "working", "role", "years",
  "experience", "including", "using", "strong", "good", "plus", "nice",
  "required", "requirements", "and", "the", "for", "you", "our", "are",
  "who", "can", "not", "all", "any", "their", "will", "would"
]);

function normalise(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(text) {
  return normalise(text).split(" ").filter((token) => token.length >= 4 && !STOP.has(token));
}

// Exact resume lines most likely to support a requirement. The critic receives
// these because a long resume is clipped before it reaches the model. The skill
// name, its aliases (k8s or EKS for Kubernetes) and short skills such as SQL or
// Go are searched too, so a requirement worded differently still finds its line.
export function findEvidenceSpans(resumeText, requirementText, limit = 2, skill = "") {
  const wanted = new Set(tokens(requirementText));
  for (const token of tokens(skill)) wanted.add(token);
  const phrases = new Set();
  if (skill) {
    for (const alias of skillAliases(skill)) {
      for (const token of tokens(alias)) wanted.add(token);
      const norm = normalise(alias);
      if (norm.length >= 2 && norm.length < 4) phrases.add(norm);
    }
  }
  if (wanted.size === 0 && phrases.size === 0) return [];
  return String(resumeText || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const lineNorm = ` ${normalise(line)} `;
      const lineTokens = new Set(tokens(line));
      let score = 0;
      for (const token of wanted) if (lineTokens.has(token)) score += 1;
      for (const phrase of phrases) if (lineNorm.includes(` ${phrase} `)) score += 1;
      return { line, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.line.slice(0, 240));
}
