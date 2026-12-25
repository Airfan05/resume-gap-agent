import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULTS = {
  baseUrl: "https://api.experientiallabs.ai/v1",
  model: "deepseek-v4.1-flash-1017"
};

function readKey() {
  if (process.env.EXPERIENTIAL_API_KEY) return process.env.EXPERIENTIAL_API_KEY.trim();
  const file = path.join(os.homedir(), ".config", "opencode", "secrets", "explabs.key");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export function getConfig() {
  return {
    baseUrl: (process.env.EXPERIENTIAL_BASE_URL || DEFAULTS.baseUrl).replace(/\/$/, ""),
    model: process.env.EXPERIENTIAL_MODEL || DEFAULTS.model,
    apiKey: readKey(),
    allowLocalFetch: process.env.RGA_ALLOW_LOCAL === "1",
    port: Number(process.env.PORT || 8097)
  };
}
