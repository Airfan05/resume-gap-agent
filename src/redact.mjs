// Removes contact identifiers before resume text leaves the machine.
// The model never needs an email, phone or profile URL to judge a skill gap.
export function redact(text) {
  if (!text) return "";
  let out = String(text).replace(/\r\n/g, "\n");
  out = out.replace(/\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/g, "[email]");
  out = out.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]");
  out = out.replace(/\b(?:linkedin|github|gitlab)\.com\/\S+/gi, "[link]");
  out = out.replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 9) return m;
    if (digits.length > 11 && !m.includes("+")) return m;
    return "[phone]";
  });
  out = out.replace(/\b\d{12,}\b/g, "[id]");
  return out;
}

export function redactJob(text) {
  return redact(text);
}
