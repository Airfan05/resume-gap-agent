import { getConfig } from "./config.mjs";

export class LlmError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

function parseContent(text) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new LlmError("The model reply was not JSON.", 502);
  }
}

export async function chatJSON({ system, user, temperature = 0.2, timeoutMs = 90000 }) {
  const cfg = getConfig();
  if (!cfg.apiKey) throw new LlmError("No API key. Set EXPERIENTIAL_API_KEY or add ~/.config/opencode/secrets/explabs.key.", 500);

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          temperature: attempt === 0 ? temperature : 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: attempt === 0 ? user : `${user}\n\nReturn valid JSON only. No prose, no code fences.` }
          ]
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const bodyText = await res.text();
      if (!res.ok) {
        throw new LlmError(`Model endpoint returned HTTP ${res.status}: ${bodyText.slice(0, 300)}`, 502);
      }
      const payload = JSON.parse(bodyText);
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new LlmError("The model returned an empty reply.", 502);
      }
      return { data: parseContent(content), model: payload.model || cfg.model, usage: payload.usage || null };
    } catch (err) {
      lastError = err;
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new LlmError("The model took too long to answer. Try again.", 504);
      }
      if (attempt === 1) break;
    }
  }
  throw lastError instanceof LlmError ? lastError : new LlmError(String(lastError?.message || lastError), 502);
}
