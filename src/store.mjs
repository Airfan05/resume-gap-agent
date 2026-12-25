import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = path.join(ROOT, "data", "runs");

export function newRunId() {
  return `r_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export async function saveRun(analysis) {
  await fs.mkdir(RUNS, { recursive: true });
  const target = path.join(RUNS, `${analysis.id}.json`);
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(analysis, null, 2)}\n`, "utf8");
  await fs.rename(tmp, target);
  return target;
}

export async function readRun(id, owner = "") {
  if (!/^r_[a-f0-9]{8,32}$/.test(String(id || ""))) return null;
  try {
    const run = JSON.parse(await fs.readFile(path.join(RUNS, `${id}.json`), "utf8"));
    // A run belongs to the account that created it. Legacy ownerless runs stay
    // closed to logged-in users; only a no-auth local install can still read them.
    if (owner && run.owner !== owner) return null;
    return run;
  } catch {
    return null;
  }
}
