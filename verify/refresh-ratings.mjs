import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.join(here, "..", "data", "courses.json");
const reportPath = path.join(here, "ratings.json");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 3;
const CHECKED_AT = new Date().toISOString().slice(0, 10);

const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const courseraEntries = Object.values(catalog)
  .flat()
  .filter((entry) => /^https:\/\/(www\.)?coursera\.org\//.test(entry.url));
const urls = [...new Set(courseraEntries.map((entry) => entry.url))];

function parseRating(html) {
  const block = html.match(/\{[^{}]*"averageFiveStarRating"[^{}]*\}/);
  if (!block) return null;
  const average = block[0].match(/"averageFiveStarRating"\s*:\s*([0-9.]+)/);
  const count = block[0].match(/"ratingCount"\s*:\s*(\d+)/);
  if (!average || !count) return null;
  const rating = Number(Number(average[1]).toFixed(2));
  if (!(rating > 0 && rating <= 5)) return null;
  return { rating, ratings: Number(count[1]) };
}

async function fetchRating(url) {
  const res = await fetch(url, {
    redirect: "follow",
    headers: {
      "user-agent": UA,
      accept: "text/html,application/xhtml+xml",
      "accept-language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const html = await res.text();
  if (!res.ok) return null;
  return parseRating(html);
}

const found = new Map();
let threw = false;
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        const value = await fetchRating(url);
        found.set(url, value);
        console.log(
          value ? `OK ${value.rating} ${value.ratings} ${url}` : `MISS ${url}`,
        );
      } catch {
        threw = true;
        console.log(`MISS ${url}`);
      }
    }
  }),
);

for (const entry of courseraEntries) {
  const value = found.get(entry.url);
  if (value) {
    entry.rating = value.rating;
    entry.ratings = value.ratings;
    entry.ratingSource = "coursera";
    entry.ratingCheckedAt = CHECKED_AT;
  } else {
    delete entry.rating;
    delete entry.ratings;
    delete entry.ratingSource;
    delete entry.ratingCheckedAt;
  }
}

const missing = urls.filter((url) => !found.get(url));
await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
await writeFile(
  reportPath,
  `${JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      total: urls.length,
      rated: urls.length - missing.length,
      missing,
    },
    null,
    2,
  )}\n`,
);

console.log(`ratings: ${urls.length - missing.length}/${urls.length} rated (${CHECKED_AT})`);
process.exit(threw ? 1 : 0);
