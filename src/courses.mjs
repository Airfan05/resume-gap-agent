import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.join(HERE, "..", "data", "courses.json");

export const ALLOWED_HOSTS = [
  "coursera.org",
  "linkedin.com",
  "youtube.com",
  "edx.org",
  "udacity.com",
  "freecodecamp.org",
  "linuxfoundation.org",
  "microsoft.com",
  "ibm.com",
  "google.com",
  "developers.google.com",
  "aws.amazon.com",
  "kaggle.com",
  "thefoa.org",
  "fiberu.org",
  "ncti.com",
  "fiberbroadband.org",
  "broadbandnation.org",
  "nexus-net.info",
  "edoxi.com",
  "cisco.com",
  "nokia.com",
  "commscope.com",
  "huawei.com"
];

const ALIASES = {
  "c++": "cpp",
  "c#": "csharp",
  ".net": "dotnet",
  "node.js": "nodejs",
  "node js": "nodejs",
  js: "javascript",
  ts: "typescript",
  "react.js": "react",
  "vue.js": "vue",
  "ci/cd": "cicd",
  "ci cd": "cicd",
  "rest api": "restapi",
  "rest apis": "restapi",
  "machine-learning": "machinelearning",
  ml: "machinelearning",
  k8s: "kubernetes",
  "fiber optics": "fiber",
  "amazon web services": "aws",
  "google cloud platform": "gcp",
  gke: "kubernetes",
  aks: "kubernetes",
  postgres: "postgresql"
};

// Words too generic to match on position alone. They resolve only when the whole
// skill is that word, so "Go-to-market" cannot borrow Go.
const GENERIC_KEYS = new Set(["go", "testing", "security", "fiber", "node", "nodejs"]);

let cachedCatalog = null;

export function loadCatalog() {
  if (cachedCatalog) return cachedCatalog;
  try {
    cachedCatalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  } catch {
    // Do not cache a miss: the server may start before the catalogue is written.
    return {};
  }
  return cachedCatalog;
}

export function normalizeSkill(skill) {
  const raw = String(skill || "").trim().toLowerCase();
  if (!raw) return "";
  if (ALIASES[raw]) return ALIASES[raw];
  const compact = raw.replace(/\s+/g, " ");
  if (ALIASES[compact]) return ALIASES[compact];
  return compact.replace(/[^a-z0-9]/g, "");
}

// Extra words accepted as evidence for a skill. Kept separate from ALIASES so
// catalogue lookup does not change: EKS is evidence for Kubernetes, while an
// "EKS" skill still has no course entry of its own.
const EVIDENCE_SYNONYMS = {
  kubernetes: ["eks"],
  sql: ["postgresql", "postgres", "mysql", "sqlite", "mariadb"]
};

// Surface forms for a skill: its normalised name, every alias that maps to it,
// and evidence-only synonyms. Used to check that a quote actually names a skill.
export function skillAliases(skill) {
  const key = normalizeSkill(skill);
  if (!key) return [];
  const out = new Set([key]);
  for (const [alias, target] of Object.entries(ALIASES)) {
    if (target === key) out.add(alias);
  }
  for (const alias of EVIDENCE_SYNONYMS[key] || []) out.add(alias);
  return [...out];
}

export function assertAllowedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "https:") throw new Error(`Course links must use HTTPS: ${url}`);
  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) throw new Error(`Course host not allowed: ${host}`);
  return url;
}

export function catalogKeyFor(skill, catalog = loadCatalog()) {
  const key = normalizeSkill(skill);
  if (!key) return null;
  if (catalog[key]) return key;
  const single = key.endsWith("s") ? key.slice(0, -1) : `${key}s`;
  if (catalog[single]) return single;
  // Match whole word combinations, never substrings: "responsive" must not
  // borrow "pon", and "fttx service assurance" must reach "serviceassurance".
  const words = String(skill).toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").trim().split(" ").filter(Boolean);
  const candidates = [];
  for (let i = 0; i < words.length; i += 1) {
    let acc = "";
    for (let j = i; j < words.length; j += 1) {
      acc += words[j];
      if (!catalog[acc]) continue;
      if (GENERIC_KEYS.has(acc) && acc !== key) continue;
      if (i === 0 || j === words.length - 1 || acc === key) candidates.push(acc);
    }
  }
  candidates.sort((a, b) => b.length - a.length);
  return candidates[0] || null;
}

function catalogResources(skill, catalog) {
  const source = catalog || loadCatalog();
  const key = catalogKeyFor(skill, source);
  if (!key) return [];
  return source[key]
    .map((entry) => {
      const rawRating = entry.rating;
      const rating = rawRating === null || rawRating === "" || rawRating === undefined ? null : Number(rawRating);
      const rawCount = entry.ratings;
      return {
        title: String(entry.title || "").trim(),
        provider: String(entry.provider || "").trim(),
        url: entry.url,
        kind: "course",
        free: Boolean(entry.free),
        rating: Number.isFinite(rating) ? rating : null,
        ratings: rawCount === null || rawCount === "" || rawCount === undefined || !Number.isFinite(Number(rawCount)) ? null : Number(rawCount),
        ratingSource: entry.ratingSource || "",
        ratingCheckedAt: entry.ratingCheckedAt || ""
      };
    })
    .filter((entry) => entry.title && entry.provider && entry.url);
}

const PROVIDER_ORDER = ["Coursera", "edX", "Udacity", "Linux Foundation", "Microsoft Learn", "Microsoft", "AWS", "Google for Developers", "Google Cloud", "IBM", "Fiber Broadband Association", "FOA", "Fiber U", "NCTI", "Nokia", "Edoxi", "Cisco", "CommScope", "Huawei", "freeCodeCamp", "Kaggle", "LinkedIn Learning", "YouTube"];

// Synonyms that should borrow a catalogued skill rather than fall back to a
// broad search. Only exact, verified courses are ever returned.
const RELATED = {
  ftth: "fttx",
  fttp: "fttx",
  fttc: "fttx",
  fttb: "fttx",
  fibre: "fiber",
  fiberoptic: "fiber",
  fibersplicing: "fiber",
  telco: "telecom",
  telecoms: "telecom",
  telecommunication: "telecom"
};

const RELATED_LABEL = {
  fttx: "FTTx",
  fiber: "fiber optics",
  telecom: "telecom",
  networkoperations: "network operations",
  serviceassurance: "service assurance"
};

export function relatedKeyFor(skill, catalog = loadCatalog()) {
  const key = normalizeSkill(skill);
  if (!key || catalog[key]) return null;
  return RELATED[key] && catalog[RELATED[key]] ? RELATED[key] : null;
}

function relevance(skill, item) {
  const words = String(skill).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 4);
  const title = String(item.title).toLowerCase();
  return words.reduce((score, word) => score + (title.includes(word) ? 1 : 0), 0);
}

export function resolveResources(skill, options = {}) {
  const limit = options.limit || 3;
  const catalog = options.catalog || loadCatalog();
  const curated = catalogResources(skill, catalog).sort((a, b) => relevance(skill, b) - relevance(skill, a) || rankCourses(a, b));
  if (curated.length > 0) {
    const seen = new Set();
    const out = [];
    for (const item of curated) {
      if (seen.has(item.url)) continue;
      try {
        assertAllowedUrl(item.url);
      } catch {
        continue;
      }
      seen.add(item.url);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }
  const related = relatedKeyFor(skill, catalog);
  if (related) {
    const label = RELATED_LABEL[related] || related;
    return catalogResources(related, catalog)
      .sort((a, b) => relevance(skill, b) - relevance(skill, a) || rankCourses(a, b))
      .filter((item) => {
        try {
          assertAllowedUrl(item.url);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, limit)
      .map((item) => ({ ...item, relatedSkill: label }));
  }
  return [];
}

export function rankCourses(a, b) {
  const ar = a.rating ?? -1;
  const br = b.rating ?? -1;
  if (ar !== br) return br - ar;
  const ap = PROVIDER_ORDER.indexOf(a.provider);
  const bp = PROVIDER_ORDER.indexOf(b.provider);
  if (ap !== bp) return (ap === -1 ? 99 : ap) - (bp === -1 ? 99 : bp);
  if (a.free !== b.free) return a.free ? -1 : 1;
  return String(a.title).localeCompare(String(b.title));
}

