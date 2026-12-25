import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.join(here, "..", "data", "courses.json");
const reportPath = path.join(here, "linkcheck.json");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;

const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const urls = [
  ...new Set(Object.values(catalog).flatMap((list) => list.map((r) => r.url))),
];

async function once(url, method) {
  const res = await fetch(url, {
    method,
    redirect: "follow",
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.body?.cancel();
  return res.status;
}

async function request(url, method) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await once(url, method);
    } catch {}
  }
  return 0;
}

async function check(url) {
  if (!url.startsWith("https://")) return { url, status: 0, ok: false };
  let status = await request(url, "HEAD");
  if (status < 200 || status >= 300) status = await request(url, "GET");
  return { url, status, ok: status >= 200 && status < 300 };
}

const results = new Array(urls.length);
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
    while (next < urls.length) {
      const i = next++;
      results[i] = await check(urls[i]);
    }
  }),
);

const failed = results
  .filter((r) => !r.ok)
  .map(({ url, status }) => ({ url, status }));
const report = {
  checkedAt: new Date().toISOString(),
  total: results.length,
  ok: results.length - failed.length,
  failed,
  results,
};

await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

console.log(`linkcheck: ${report.ok}/${report.total} ok (${report.checkedAt})`);
for (const f of failed) console.log(`  FAIL ${f.status} ${f.url}`);

process.exit(failed.length === 0 ? 0 : 1);
