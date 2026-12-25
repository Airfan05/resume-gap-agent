const STATUS_CREDIT = { met: 1, partial: 0.5, missing: 0 };

export function clampImportance(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 3;
  return Math.min(5, Math.max(1, Math.round(n)));
}

// The model never supplies the score. It only supplies statuses and importance,
// so the number is reproducible from the requirements it was given.
export function fitFromRequirements(requirements) {
  const reqs = Array.isArray(requirements) ? requirements : [];
  const counts = { met: 0, partial: 0, missing: 0 };
  if (reqs.length === 0) {
    return { score: 0, verdict: "not_yet", met: 0, partial: 0, missing: 0 };
  }
  let total = 0;
  let earned = 0;
  for (const req of reqs) {
    const weight = clampImportance(req.importance);
    total += weight;
    const status = STATUS_CREDIT[req.status] === undefined ? "missing" : req.status;
    counts[status] += 1;
    earned += weight * STATUS_CREDIT[status];
  }
  const score = total === 0 ? 0 : Math.round((earned / total) * 100);
  return { score, verdict: verdictFor(score), ...counts };
}

export function verdictFor(score) {
  if (score >= 80) return "strong";
  if (score >= 60) return "competitive";
  if (score >= 40) return "stretch";
  return "not_yet";
}
