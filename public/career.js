// Career pages for one run: reusable evidence, role comparison, hard
// conditions, interview questions and report-to-report changes. Inputs are kept
// in this browser, scoped to the run that produced them.

const STORE_ROOT = "rga:career:v1";
const CONDITION_KINDS = new Set(["logistics", "education", "experience"]);
const FALLBACK_LOGISTICS = /\b(?:availability|available|start date|starting|internship|commitment|duration|visa|work authori[sz]ation|right to work|relocat\w*|notice period|location|citizen|clearance|final[- ]year|on-?site|remote|hybrid|full[- ]time|part[- ]time)\b/i;
const FALLBACK_EDUCATION = /\b(?:bachelor|master|degree|diploma|phd|doctorate|bsc|msc|mba|beng|meng)\b/i;
const FALLBACK_EXPERIENCE = /\b\d+\+?\s*years?\b|\byears? of experience\b/i;
const STATUS_CREDIT = { met: 1, partial: 0.5, missing: 0 };

let sequence = 0;

function nextId(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

function clampImportance(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(5, Math.max(1, Math.round(number))) : 3;
}

function requirementText(req) {
  return String(req?.text || req?.requirement || "").trim();
}

function safeUrl(value) {
  const text = String(value || "").trim();
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : "";
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "dataset") Object.assign(node.dataset, value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child !== null && child !== undefined) node.append(child);
  }
  return node;
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function storageKey(page, scope) {
  const safeScope = String(scope || "current").replace(/[^a-z0-9._-]/gi, "_").slice(0, 80);
  return `${STORE_ROOT}:${page}:${safeScope}`;
}

export function readStore(page, scope, fallback = {}, storage = defaultStorage()) {
  try {
    const raw = storage?.getItem(storageKey(page, scope));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function writeStore(page, scope, value, storage = defaultStorage()) {
  try {
    storage?.setItem(storageKey(page, scope), JSON.stringify(value));
  } catch {
    /* private mode or a full quota: the page still works without history */
  }
}

// Older reports predate the classify pass, so the kind is recovered here with
// the same narrow order the server uses: logistics, education, experience, skill.
export function requirementKind(req) {
  const kind = String(req?.kind || "");
  if (kind === "skill" || CONDITION_KINDS.has(kind)) return kind;
  const text = requirementText(req) || String(req?.skill || "");
  if (FALLBACK_LOGISTICS.test(text)) return "logistics";
  if (FALLBACK_EDUCATION.test(text)) return "education";
  if (FALLBACK_EXPERIENCE.test(text)) return "experience";
  return "skill";
}

export function requirementKey(req) {
  const skill = norm(req?.skill);
  const text = norm(requirementText(req));
  if (!skill && !text) return "";
  return `${requirementKind(req)}|${skill || text}`;
}

export function scoreOf(report) {
  const raw = report?.fit?.score;
  const fitScore = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  if (Number.isFinite(fitScore)) return Math.min(100, Math.max(0, Math.round(fitScore)));
  const requirements = Array.isArray(report?.requirements) ? report.requirements : [];
  let total = 0;
  let earned = 0;
  for (const req of requirements) {
    const weight = clampImportance(req?.importance);
    total += weight;
    earned += weight * (STATUS_CREDIT[req?.status] || 0);
  }
  return total ? Math.round((earned / total) * 100) : 0;
}

export function reportId(report, index = 0) {
  const id = String(report?.id || "").trim();
  if (id) return id;
  const created = String(report?.createdAt || "").trim();
  return created ? `x-${created}` : `idx-${index}`;
}

// Same role means the same job title. Company and URL cannot be part of the
// key: a pasted posting has neither, and re-running a link and a paste of the
// same job must still compare.
function roleKey(report) {
  const title = norm(report?.job?.title);
  if (title) return `t:${title}`;
  const id = String(report?.id || "").trim();
  return id ? `id:${id}` : "";
}

function roleLabel(report) {
  return String(report?.job?.title || "").trim() || "Untitled role";
}

// The newest report is either the latest timestamp or the first entry of a
// history the caller already sorted newest first.
function pairValue(entry) {
  const time = Date.parse(String(entry?.report?.createdAt || ""));
  return Number.isFinite(time) ? time : -(Number(entry?.index) || 0);
}

function requirementsOf(report) {
  return (Array.isArray(report?.requirements) ? report.requirements : []).filter(
    (req) => req && typeof req === "object" && (String(req.skill || "").trim() || requirementText(req))
  );
}

export function hardConditions(analysis) {
  const source = requirementsOf(analysis).length
    ? requirementsOf(analysis)
    : (Array.isArray(analysis?.gaps) ? analysis.gaps : []);
  return source.filter(req => {
    const text = requirementText(req);
    if (!text || /\b(preferred|desirable|bonus|nice[- ]to[- ]have|optional)\b/i.test(text)) return false;
    return requirementKind(req) !== "skill" ||
      /\b(licen[cs]e|licen[cs]ed|work permit|security clearance|right to work|shift work|night shifts?|onsite|on-site|relocat(?:e|ion))\b/i.test(text);
  });
}

export function evidenceCandidates(analysis) {
  const out = [];
  const seen = new Set();
  const push = (text, skill, source) => {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (value.length < 12) return;
    const key = norm(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ text: value, skill: String(skill || "").trim(), source });
  };
  for (const req of requirementsOf(analysis)) {
    if (req.status === "missing" || !req.evidence || requirementKind(req) === "logistics") continue;
    push(req.evidence, req.skill, req.status === "met" ? "met requirement" : "partial evidence");
  }
  for (const strength of Array.isArray(analysis?.strengths) ? analysis.strengths : []) {
    push(strength?.evidence, strength?.skill, "strength");
  }
  return out.slice(0, 6);
}

export function interviewQuestions(analysis) {
  const out = [];
  const seen = new Set();
  const evidenceSeen = new Set();
  const push = (key, prompt, skill, evidence, status) => {
    const quote = String(evidence || "").replace(/\s+/g, " ").trim();
    const quoteKey = norm(quote);
    if (!key || !quote || seen.has(key) || evidenceSeen.has(quoteKey)) return;
    seen.add(key);
    evidenceSeen.add(quoteKey);
    out.push({ key, prompt, skill: String(skill || "").trim(), evidence: quote, status: status || "" });
  };
  for (const req of requirementsOf(analysis)) {
    if (!req.evidence || req.status === "missing" || requirementKind(req) === "logistics") continue;
    const key = requirementKey(req);
    const skill = String(req.skill || "this requirement").trim();
    if (req.status === "met") {
      push(
        `q|${key}`,
        `Your résumé says “${req.evidence}”. For ${skill}, talk me through what you built and how you measured the result.`,
        req.skill,
        req.evidence,
        req.status
      );
    } else {
      push(
        `q|${key}`,
        `Your résumé says “${req.evidence}” for ${skill}. The posting asks “${requirementText(req)}”. What would you add to show you meet all of it?`,
        req.skill,
        req.evidence,
        req.status
      );
    }
  }
  (Array.isArray(analysis?.strengths) ? analysis.strengths : []).forEach((strength, index) => {
    const skill = String(strength?.skill || "").trim();
    if (!skill || !strength?.evidence) return;
    push(
      `s|${norm(skill)}|${index}`,
      `You list “${strength.evidence}” as a strength in ${skill}. Describe the hardest part and the outcome.`,
      skill,
      strength.evidence,
      "strength"
    );
  });
  return out.slice(0, 6);
}

export function sharedGaps(reports) {
  const list = (Array.isArray(reports) ? reports : []).filter(Boolean);
  const byKey = new Map();
  list.forEach((report, index) => {
    const seen = new Set();
    for (const gap of Array.isArray(report?.gaps) ? report.gaps : []) {
      const key = norm(gap?.skill) || norm(gap?.requirement);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      let entry = byKey.get(key);
      if (!entry) {
        entry = { skill: String(gap.skill || gap.requirement || "").trim(), importance: 0, roles: [], resource: null };
        byKey.set(key, entry);
      }
      entry.importance = Math.max(entry.importance, clampImportance(gap.importance));
      entry.roles.push(index);
      const resource = (Array.isArray(gap.resources) ? gap.resources : []).find((item) => item && safeUrl(item.url));
      if (!entry.resource && resource) {
        entry.resource = {
          title: String(resource.title || "").trim() || "course",
          provider: String(resource.provider || "").trim(),
          url: safeUrl(resource.url)
        };
      }
    }
  });
  return [...byKey.values()]
    .filter((entry) => entry.roles.length >= 2)
    .sort((a, b) => b.roles.length - a.roles.length || b.importance - a.importance);
}

export function sameRoleGroups(reports) {
  const map = new Map();
  (Array.isArray(reports) ? reports : []).forEach((report, index) => {
    if (!report || typeof report !== "object") return;
    const key = roleKey(report);
    if (!key) return;
    if (!map.has(key)) map.set(key, { key, label: roleLabel(report), reports: [] });
    map.get(key).reports.push({ report, index });
  });
  const groups = [];
  for (const group of map.values()) {
    group.reports.sort((a, b) => pairValue(b) - pairValue(a));
    if (group.reports.length >= 2) {
      groups.push({ key: group.key, label: group.label, reports: group.reports.map((entry) => entry.report) });
    }
  }
  return groups;
}

// Matching is by kind and skill, never by fuzzy text: a reworded requirement
// lands in added/removed and is shown as unmatched instead of silently paired.
export function diffReports(base, next) {
  const buckets = new Map();
  for (const req of requirementsOf(base)) {
    const key = requirementKey(req);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(req);
  }
  const matched = [];
  const added = [];
  for (const req of requirementsOf(next)) {
    const key = requirementKey(req);
    if (!key) continue;
    const bucket = buckets.get(key);
    if (bucket && bucket.length) {
      const before = bucket.shift();
      matched.push({
        key,
        before,
        after: req,
        statusChanged: String(before.status || "") !== String(req.status || ""),
        evidenceChanged: String(before.evidence || "").trim() !== String(req.evidence || "").trim()
      });
    } else {
      added.push(req);
    }
  }
  const removed = [...buckets.values()].flat();
  const changed = matched.filter((item) => item.statusChanged || item.evidenceChanged);
  return {
    matched,
    changed,
    added,
    removed,
    unchanged: matched.filter((item) => !item.statusChanged && !item.evidenceChanged),
    scoreBefore: scoreOf(base),
    scoreAfter: scoreOf(next),
    delta: scoreOf(next) - scoreOf(base)
  };
}

function poolEntries(analysis, history) {
  const out = [];
  const seen = new Set();
  const add = (report) => {
    if (!report || typeof report !== "object") return;
    const id = reportId(report, out.length);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, report, index: out.length });
  };
  add(analysis);
  for (const report of Array.isArray(history) ? history : []) add(report);
  return out;
}

function careerHead(title, sub) {
  return el("header", { class: "career-head" }, [
    el("h2", { text: title }),
    el("p", { class: "career-sub", text: sub })
  ]);
}

function careerSection(title, meta, body) {
  return el("section", { class: "career-section" }, [
    el("div", { class: "section-head" }, [
      el("h3", { text: title }),
      meta ? el("span", { class: "note", text: meta }) : null
    ]),
    body
  ]);
}

function statusNode() {
  return el("p", { class: "career-status", role: "status" });
}

function empty(text) {
  return el("p", { class: "career-empty", text });
}

function tag(text) {
  return el("span", { class: "tag", text });
}

function statusChip(status, label) {
  const value = STATUS_CREDIT[status] === undefined ? "missing" : status;
  return el("span", { class: `career-chip ${value}`, text: label || value });
}

function kindLabel(req) {
  const kind = requirementKind(req);
  return kind === "skill" ? "skill" : kind;
}

function statusTransition(before, after) {
  return el("span", { class: "career-transition" }, [
    statusChip(before),
    el("span", { class: "note", text: "→" }),
    statusChip(after)
  ]);
}

function quoteLine(label, text) {
  const value = String(text || "").trim();
  return el("p", { class: "career-evidence" }, [
    el("span", { class: "note", text: `${label}: ` }),
    value ? el("span", { text: `“${value}”` }) : el("em", { text: "no evidence quote" })
  ]);
}

function reportDate(report) {
  const time = Date.parse(String(report?.createdAt || ""));
  return Number.isFinite(time)
    ? new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
    : "";
}

function reportPicked(report) {
  const time = Date.parse(String(report?.createdAt || ""));
  const when = Number.isFinite(time)
    ? new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "undated";
  return `${when} · ${scoreOf(report)}/100`;
}

function reportStamp(report) {
  return [
    String(report?.job?.company || "").trim(),
    reportDate(report),
    `${scoreOf(report)}/100`
  ].filter(Boolean).join(" · ");
}

function fitCounts(report) {
  const fit = report?.fit || {};
  const values = [Number(fit.met), Number(fit.partial), Number(fit.missing)];
  if (values.every(Number.isFinite)) {
    return { met: values[0], partial: values[1], missing: values[2] };
  }
  const counts = { met: 0, partial: 0, missing: 0 };
  for (const req of Array.isArray(report?.requirements) ? report.requirements : []) {
    if (counts[req?.status] !== undefined) counts[req.status] += 1;
    else counts.missing += 1;
  }
  return counts;
}

function linkTo(resource) {
  const url = safeUrl(resource?.url);
  if (!url) return null;
  return el("a", {
    class: "career-link",
    href: url,
    target: "_blank",
    rel: "noopener noreferrer",
    text: String(resource.title || resource.provider || url)
  });
}

function libraryItems(library) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(library) ? library : []) {
    const text = String(typeof entry === "string" ? entry : entry?.text || "").replace(/\s+/g, " ").trim();
    const key = norm(text);
    if (!text || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: entry && typeof entry === "object" ? String(entry.id || "") : "",
      text
    });
  }
  return out;
}

function mergeLibrary(list, text, id) {
  const key = norm(text);
  if (list.some((entry) => norm(entry.text) === key)) return list;
  return [...list, { id: String(id || ""), text }];
}

function mountLibrary(root, ctx, scope) {
  const state = readStore("library", scope, { draft: "" });
  let draft = typeof state.draft === "string" ? state.draft.slice(0, 500) : "";
  let items = libraryItems(ctx.library);
  let pending = "";
  const confirming = new Set();

  root.append(careerHead(
    "Evidence library",
    "Keep the proof you want to reuse. Nothing is saved until you approve the exact text."
  ));

  const status = statusNode();
  const saved = el("section", { class: "career-section" });
  const add = el("section", { class: "career-section" });
  const area = el("textarea", {
    rows: "3",
    maxlength: "500",
    "aria-label": "Evidence to save",
    placeholder: "One claim you can back up, with the result it produced."
  });
  area.value = draft;
  const approval = el("div", { class: "career-approval", hidden: "" });
  const approveQuote = el("blockquote", { class: "quote" });

  const persistDraft = () => writeStore("library", scope, { draft });

  function renderSaved() {
    saved.replaceChildren();
    saved.append(el("div", { class: "section-head" }, [
      el("h3", { text: "saved evidence" }),
      el("span", { class: "note", text: `${items.length} item${items.length === 1 ? "" : "s"}` })
    ]));
    if (!items.length) {
      saved.append(el("p", { class: "hint", text: "Nothing saved yet. Add a claim you can back up." }));
      return;
    }
    const list = el("ul", { class: "career-list" });
    for (const item of items) {
      const remove = ctx.removeEvidence && item.id
        ? el("button", {
            type: "button",
            class: "ghost",
            text: "Remove",
            onclick: (event) => {
              const button = event.currentTarget;
              if (!confirming.has(item.id)) {
                confirming.add(item.id);
                button.textContent = "Confirm remove";
                return;
              }
              confirming.delete(item.id);
              Promise.resolve(ctx.removeEvidence(item.id))
                .then(() => {
                  items = items.filter((entry) => entry.id !== item.id);
                  renderSaved();
                  renderSuggestions();
                  status.textContent = "Removed from the library.";
                })
                .catch(() => {
                  status.textContent = "Could not remove that evidence. Try again.";
                });
            }
          })
        : null;
      list.append(el("li", { class: "career-item career-saved" }, [
        el("p", { class: "career-evidence", text: item.text }),
        remove
      ]));
    }
    saved.append(list);
  }

  async function approve() {
    if (!pending) return;
    if (!ctx.saveEvidence) {
      status.textContent = "Saving is not available on this page.";
      return;
    }
    const text = pending;
    const button = approval.querySelector("button");
    if (button) button.disabled = true;
    try {
      const result = await ctx.saveEvidence(text);
      const id = typeof result === "string" ? result : String(result?.id || "");
      const hosted = libraryItems(ctx.library);
      items = hosted.some((entry) => norm(entry.text) === norm(text)) ? hosted : mergeLibrary(items, text, id);
      pending = "";
      draft = "";
      area.value = "";
      persistDraft();
      approval.hidden = true;
      renderSaved();
      renderSuggestions();
      status.textContent = "Evidence approved and saved.";
    } catch {
      status.textContent = "Could not save that evidence. Try again.";
    } finally {
      if (button) button.disabled = false;
    }
  }

  function review() {
    const text = draft.replace(/\s+/g, " ").trim();
    if (text.length < 12) {
      status.textContent = "Write at least one sentence before saving it.";
      area.focus();
      return;
    }
    pending = text.slice(0, 500);
    approveQuote.textContent = pending;
    approval.hidden = false;
    approval.querySelector("button")?.focus();
  }

  area.addEventListener("input", () => {
    draft = area.value;
    persistDraft();
  });

  const reviewButton = el("button", { type: "button", class: "ghost", text: "Review for approval", onclick: review });
  const approveButton = el("button", {
    type: "button",
    class: "ghost",
    text: "Approve and save",
    onclick: () => {
      approve().catch(() => {
        status.textContent = "Could not save that evidence. Try again.";
      });
    }
  });
  const cancelButton = el("button", {
    type: "button",
    class: "ghost",
    text: "Cancel",
    onclick: () => {
      pending = "";
      approval.hidden = true;
      status.textContent = "";
      area.focus();
    }
  });
  approval.append(
    el("p", { class: "note", text: "Approve this exact text to add it to the shared library." }),
    approveQuote,
    el("div", { class: "career-actions" }, [approveButton, cancelButton])
  );

  add.append(el("div", { class: "section-head" }, [el("h3", { text: "add evidence" })]));
  const suggestionHint = el("p", { class: "hint", text: "Start from a claim already in this analysis:" });
  const suggestions = el("div", { class: "career-suggestions" });

  function renderSuggestions() {
    const savedKeys = new Set(items.map((entry) => norm(entry.text)));
    const candidates = evidenceCandidates(ctx.analysis).filter((candidate) => !savedKeys.has(norm(candidate.text)));
    suggestions.replaceChildren();
    suggestionHint.hidden = candidates.length === 0;
    for (const candidate of candidates) {
      suggestions.append(el("div", { class: "career-suggestion" }, [
        el("div", {}, [
          el("blockquote", { class: "quote", text: candidate.text }),
          el("span", { class: "note", text: candidate.source })
        ]),
        el("button", {
          type: "button",
          class: "ghost",
          text: "Use this",
          onclick: () => {
            area.value = candidate.text.slice(0, 500);
            draft = area.value;
            persistDraft();
            status.textContent = "Review the text, then approve it.";
            area.focus();
          }
        })
      ]));
    }
  }

  add.append(suggestionHint, suggestions, area, el("div", { class: "career-actions" }, [reviewButton]), approval, status);

  root.append(saved, add);
  renderSaved();
  renderSuggestions();
}

function mountCompare(root, ctx, scope) {
  const pool = poolEntries(ctx.analysis, ctx.history);
  root.append(careerHead(
    "Compare roles",
    "Put two or three roles side by side: score, gaps you share, and the next step for each."
  ));
  if (!pool.length) {
    root.append(empty("No analysed roles yet. Run an analysis first."));
    return;
  }

  const stored = readStore("compare", scope, {});
  const known = new Set(pool.map((entry) => entry.id));
  let ids = Array.isArray(stored.ids)
    ? stored.ids.map(String).filter((id) => known.has(id)).slice(0, 3)
    : [];
  if (!ids.length) ids = defaultShortlist(pool);

  const status = statusNode();
  const out = el("div", { class: "career-compare" });
  const choose = el("fieldset", { class: "career-choose" });
  choose.append(el("legend", { text: "choose two or three roles" }));
  const options = el("div", { class: "career-options" });
  const boxes = new Map();

  for (const entry of pool) {
    const id = nextId("career-role");
    const box = el("input", { type: "checkbox", id, value: entry.id });
    box.checked = ids.includes(entry.id);
    boxes.set(entry.id, box);
    box.addEventListener("change", () => {
      const checked = [...boxes.values()].filter((node) => node.checked).map((node) => node.value);
      if (checked.length > 3) {
        box.checked = false;
        status.textContent = "Compare at most three roles.";
        return;
      }
      ids = checked;
      writeStore("compare", scope, { ids });
      status.textContent = "";
      renderComparison();
    });
    options.append(el("label", { class: "career-option", for: id }, [
      box,
      el("span", {}, [
        el("strong", { text: roleLabel(entry.report) }),
        el("span", { class: "note", text: reportStamp(entry.report) })
      ])
    ]));
  }
  choose.append(options);

  function defaultShortlist(entries) {
    const chosen = [];
    const roles = new Set();
    for (const entry of entries) {
      if (chosen.length >= 3) break;
      const key = roleKey(entry.report);
      if (key && roles.has(key)) continue;
      if (key) roles.add(key);
      chosen.push(entry.id);
    }
    return chosen;
  }

  function renderComparison() {
    const chosen = ids.map((id) => pool.find((entry) => entry.id === id)).filter(Boolean);
    out.replaceChildren();
    if (chosen.length < 2) {
      out.append(empty("Pick another role to see shared gaps and a side-by-side score."));
      return;
    }
    const reports = chosen.map((entry) => entry.report);
    const scores = reports.map(scoreOf);
    const best = Math.max(...scores);
    const bestName = roleLabel(reports[scores.indexOf(best)]);

    const grid = el("div", { class: "career-grid" });
    reports.forEach((report, index) => {
      const counts = fitCounts(report);
      const score = scores[index];
      grid.append(el("article", { class: "career-card" }, [
        el("div", { class: "career-card-head" }, [
          el("h3", { text: roleLabel(report) }),
          el("span", { class: "career-score" }, [String(score), el("small", { text: "/100" })])
        ]),
        el("p", { class: "note", text: reportStamp(report) }),
        el("div", { class: "career-counts" }, [
          statusChip("met", `${counts.met} met`),
          statusChip("partial", `${counts.partial} partial`),
          statusChip("missing", `${counts.missing} missing`)
        ]),
        score === best
          ? el("span", { class: "career-best", text: "highest score" })
          : el("span", { class: "note", text: `${best - score} points behind ${bestName}` })
      ]));
    });
    out.append(careerSection("scores", `${reports.length} roles`, grid));

    const shared = sharedGaps(reports);
    let sharedBody;
    if (!shared.length) {
      sharedBody = el("p", { class: "hint", text: "No gap appears in more than one of these roles." });
    } else {
      const list = el("ol", { class: "career-list" });
      for (const gap of shared) {
        list.append(el("li", { class: "career-item" }, [
          el("div", { class: "career-gap-head" }, [
            el("strong", { text: gap.skill }),
            tag(`in ${gap.roles.length} of ${reports.length}`),
            el("span", { class: "note", text: `weight ${gap.importance}` })
          ]),
          el("p", {
            class: "why",
            text: gap.resource
              ? `Take ${gap.resource.title}${gap.resource.provider ? ` (${gap.resource.provider})` : ""}.`
              : `Build one small ${gap.skill} exercise and add the result to your résumé.`
          }),
          gap.resource ? linkTo(gap.resource) : null
        ]));
      }
      sharedBody = list;
    }
    out.append(careerSection("shared gaps", String(shared.length), sharedBody));

    const steps = shared.map((gap) => gap.resource
      ? `Take ${gap.resource.title} for ${gap.skill}.`
      : `Build a small ${gap.skill} project and add the result to your résumé.`).slice(0, 5);
    if (!steps.length) {
      for (const report of reports) {
        const action = report?.plan?.[0]?.actions?.[0];
        if (action) steps.push(`${roleLabel(report)}: ${action}`);
      }
    }
    out.append(careerSection(
      "actionable steps",
      "",
      steps.length
        ? el("ol", { class: "career-steps" }, steps.map((text) => el("li", { text })))
        : el("p", { class: "hint", text: "No shared action steps yet." })
    ));
  }

  root.append(choose, status, out);
  renderComparison();
}

function mountConditions(root, ctx, scope) {
  root.append(careerHead(
    "Hard conditions",
    "These are not skills. Each condition is quoted from the posting; answer whether you can confirm it for this application."
  ));
  if (!ctx.analysis) {
    root.append(empty("Run an analysis to see the posting's hard conditions."));
    return;
  }
  const items = hardConditions(ctx.analysis);
  if (!items.length) {
    root.append(empty("This posting lists no conditions outside skills."));
    return;
  }

  const stored = readStore("conditions", scope, {});
  const answers = stored.answers && typeof stored.answers === "object" && !Array.isArray(stored.answers)
    ? { ...stored.answers }
    : {};
  const status = statusNode();
  const list = el("ol", { class: "career-list" });

  function refreshSummary() {
    const values = items.map((req) => answers[requirementKey(req) || `idx-${items.indexOf(req)}`]);
    const confirmed = values.filter((value) => value === "confirmed").length;
    const unknown = values.filter((value) => value === "unknown").length;
    status.textContent = `${confirmed} confirmed · ${unknown} unknown · ${items.length - confirmed - unknown} unanswered`;
  }

  items.forEach((req, index) => {
    const key = requirementKey(req) || `idx-${index}`;
    const name = nextId("career-condition");
    const answer = (value) => {
      answers[key] = value;
      writeStore("conditions", scope, { answers });
      refreshSummary();
    };
    const radio = (value, label) => {
      const input = el("input", { type: "radio", name, value });
      input.checked = answers[key] === value;
      input.addEventListener("change", () => {
        if (input.checked) answer(value);
      });
      return el("label", { class: "career-answer" }, [input, el("span", { text: label })]);
    };
    list.append(el("li", { class: "career-item" }, [
      el("div", { class: "career-gap-head" }, [
        tag(kindLabel(req)),
        el("span", { class: "note", text: `weight ${clampImportance(req.importance)}` }),
        statusChip(req.status)
      ]),
      el("blockquote", { class: "quote", text: requirementText(req) }),
      req.evidence ? quoteLine("Your résumé already says", req.evidence) : null,
      el("fieldset", { class: "career-answers" }, [
        el("legend", { text: "Can you confirm this condition?" }),
        radio("confirmed", "Confirmed"),
        radio("unknown", "Unknown yet")
      ])
    ]));
  });

  root.append(status, list);
  refreshSummary();
}

const SCOUT_MAX_TURNS = 13;
const SCOUT_PRESENCE = {
  opening: "Opening the chat…",
  ready: "Ready when you are.",
  listening: "Listening…",
  thinking: "Thinking…",
  speaking: "Replying aloud…",
  error: "Scout could not start."
};
const scoutOpening = new Map();

function scoutTurns(value) {
  return (Array.isArray(value) ? value : [])
    .filter(turn => (turn?.role === "user" || turn?.role === "assistant") &&
      typeof turn.text === "string" && turn.text.trim())
    .map(turn => ({ role: turn.role, text: turn.text }));
}

function mountInterview(root, ctx, scope) {
  const threadKey = `${ctx.username || "guest"}.${scope}`;
  let storage = null;
  try { storage = sessionStorage; } catch {}
  const thread = readStore("scout", threadKey, {}, storage);
  let turns = scoutTurns(thread.turns);
  let destroyed = false;
  let voice = null;
  const role = ctx.analysis?.job?.title;
  const presence = el("p", {
    class: "scout-presence",
    text: role ? `Practising for ${String(role).slice(0, 60)}` : "Career and interview practice"
  });
  const stage = el("header", { class: "scout-stage" }, [
    el("span", { class: "scout-portrait" }, [
      el("img", { src: "/scout-body.webp", alt: "", width: "480", height: "512" }),
      el("span", { class: "scout-wing", "aria-hidden": "true" })
    ]),
    el("div", { class: "scout-identity" }, [el("h2", { text: "Scout" }), presence])
  ]);
  const area = el("textarea", { id: "scout-message", rows: "2", maxlength: "2000", required: "", placeholder: "Write to Scout…" });
  area.value = typeof thread.draft === "string" ? thread.draft : "";
  area.addEventListener("input", persist);
  const log = el("div", { class: "scout-log", role: "log", "aria-label": "Conversation with Scout", tabindex: "0" });
  const status = el("p", { class: "scout-status", role: "status" });
  const send = el("button", { class: "primary", type: "submit", text: "Send to Scout" });
  const form = el("form", { class: "scout-compose" }, [
    el("label", { for: "scout-message", text: "Your message" }), area,
    el("div", { class: "scout-controls" }, [
      send
    ])
  ]);
  const typing = el("details", { class: "scout-typing" }, [el("summary", { text: "Type a reply" }), form]);
  typing.open = Boolean(area.value);
  const last = el("p", { class: "scout-last", "aria-live": "polite" });
  const startVoice = el("button", { class: "ghost", type: "button", text: "Start voice", hidden: "" });
  const endVoice = el("button", { class: "ghost", type: "button", text: "End voice", hidden: "" });
  const voiceNote = el("p", {
    class: "hint",
    text: "Voice input isn’t available here. Type your reply below.",
    hidden: ""
  });
  const retry = el("button", {
    class: "scout-retry ghost",
    type: "button",
    text: "Try opening Scout again",
    hidden: ""
  });
  const audio = el("section", { class: "scout-audio", "aria-label": "Voice" }, [
    el("div", { class: "scout-audio-head" }, [el("span", { class: "note", text: "Last from Scout" }), last]),
    el("div", { class: "scout-audio-actions" }, [startVoice, endVoice, voiceNote]),
    el("small", { class: "hint", text: "Scout’s voice is AI-generated. Your browser transcribes your speech." })
  ]);

  function persist() {
    if (!destroyed) writeStore("scout", threadKey, { turns, draft: area.value }, storage);
  }

  function setStage(state, label) {
    stage.dataset.state = state;
    presence.textContent = label || SCOUT_PRESENCE[state] || SCOUT_PRESENCE.ready;
  }

  function lastScoutLine() {
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      if (turns[index].role === "assistant") return turns[index].text;
    }
    return "";
  }

  function syncVoice() {
    if (!voice) return;
    if (!voice.supported) {
      startVoice.hidden = true;
      endVoice.hidden = true;
      voiceNote.hidden = false;
      typing.open = true;
      return;
    }
    voiceNote.hidden = true;
    const active = Boolean(voice.active);
    startVoice.disabled = !turns.length || send.disabled;
    startVoice.hidden = active;
    endVoice.hidden = !active;
  }

  async function ask(list, opening) {
    const body = opening
      ? { runId: ctx.analysis?.id, turns: [], opening: true }
      : { runId: ctx.analysis?.id, turns: list };
    const response = await fetch("/api/scout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    let data = {};
    try { data = await response.json(); } catch { /* non-JSON error page */ }
    if (!response.ok || typeof data?.reply !== "string" || !data.reply.trim()) {
      throw new Error(data?.error || "Scout couldn’t reply. Try sending again.");
    }
    return data.reply.trim();
  }

  function adoptOpening(reply) {
    if (destroyed || turns.length) return;
    turns = [{ role: "assistant", text: reply }];
    persist();
    send.disabled = false;
    syncVoice();
    bubble(turns[0]);
    last.textContent = reply;
    setStage("ready");
    if (voice?.active) voice.speak(reply);
  }

  function failOpening(err) {
    if (turns.length || destroyed) return;
    setStage("error");
    last.textContent = "I couldn’t connect. Give me another try.";
    send.disabled = false;
    typing.open = true;
    syncVoice();
    status.textContent = err instanceof TypeError
      ? "Connection lost. Scout could not open the chat."
      : (err?.message || "Scout could not open the chat.");
    retry.hidden = false;
  }

  function openScout() {
    if (turns.length) return;
    retry.hidden = true;
    send.disabled = true;
    status.textContent = "";
    setStage("opening");
    last.textContent = SCOUT_PRESENCE.opening;
    if (!scoutOpening.has(threadKey)) {
      scoutOpening.set(threadKey, ask([], true));
    }
    return scoutOpening.get(threadKey)
      .then(adoptOpening)
      .catch(failOpening)
      .finally(() => scoutOpening.delete(threadKey));
  }

  function bubble(turn) {
    const mine = turn.role === "user";
    const node = el("div", { class: mine ? "scout-bubble mine" : "scout-bubble" }, [
      el("strong", { text: mine ? "You" : "Scout" }), el("p", { text: turn.text })
    ]);
    if (mine && ctx.saveEvidence) {
      const saved = ctx.library?.some(entry => entry.text === turn.text);
      const save = el("button", { type: "button", text: saved ? "Saved to evidence" : "Save to evidence" });
      save.disabled = Boolean(saved);
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          await ctx.saveEvidence(turn.text);
          save.textContent = "Saved to evidence";
          status.textContent = "Answer saved to your evidence library.";
        } catch {
          save.disabled = false;
          status.textContent = "Couldn’t save that answer. Try again.";
        }
      });
      node.append(save);
    }
    log.append(node);
    log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top;
    return node;
  }
  root.append(el("section", { class: "scout-chat", "aria-label": "Scout career coach" }, [
    stage, retry, audio, status, typing,
    el("details", { class: "scout-transcript" }, [el("summary", { text: "Conversation transcript" }), log])
  ]));
  turns.forEach(bubble);
  last.textContent = lastScoutLine() || "Scout hasn’t spoken yet.";
  setStage(turns.length ? "ready" : "opening", turns.length ? undefined : SCOUT_PRESENCE.opening);

  retry.addEventListener("click", () => { openScout(); });

  function syncVoiceState(state) {
    if (destroyed) return;
    if (typeof state === "string" && state) setStage(state);
    syncVoice();
  }

  import("./scout-voice.js").then(module => {
    if (destroyed || typeof module?.createScoutVoice !== "function") {
      voiceNote.hidden = false;
      return;
    }
    voice = module.createScoutVoice({
      onTranscript(text) {
        if (destroyed) return;
        const said = String(text || "").trim();
        if (!said) return;
        if (area.value.trim()) {
          status.textContent = "You already have a typed draft. Send or clear it before using voice.";
          try { voice?.stop(); } catch { /* already stopped */ }
          syncVoice();
          return;
        }
        area.value = said;
        persist();
        form.requestSubmit();
      },
      onState: syncVoiceState,
      onError(message) {
        if (destroyed) return;
        typing.open = true;
        status.textContent = String(message || "Voice stopped. Type your reply below.");
        syncVoice();
      }
    });
    syncVoice();
  }).catch(() => {
    if (!destroyed) { voiceNote.hidden = false; typing.open = true; }
  });

  startVoice.addEventListener("click", () => {
    if (!voice || !voice.supported) return;
    try {
      // Unlock audio inside the tap so a mobile browser may play the server's WAV.
      // The greeting is spoken as soon as it arrives if voice was started first.
      voice.start(lastScoutLine());
      syncVoice();
    } catch {
      status.textContent = "Voice could not start. Type your reply below.";
      syncVoice();
    }
  });
  endVoice.addEventListener("click", () => {
    try { voice?.stop(); } catch { /* already stopped */ }
    syncVoice();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const message = area.value.trim();
    if (send.disabled || !message) return;
    const user = { role: "user", text: message };
    // A legacy thread can end on a user turn whose reply never arrived; keeping
    // it would break the alternating history the server accepts.
    if (turns.at(-1)?.role === "user") turns = turns.slice(0, -1);
    const outbound = [...turns, user].slice(-SCOUT_MAX_TURNS);
    if (voice?.active && stage.dataset.state !== "thinking") voice.stop();
    persist();
    send.disabled = true;
    syncVoice();
    area.readOnly = true;
    area.value = "";
    status.textContent = "";
    setStage("thinking");
    const pending = bubble(user);
    try {
      const reply = await ask(outbound, false);
      if (destroyed) return;
      const line = { role: "assistant", text: reply };
      turns.push(user, line);
      persist();
      bubble(line);
      last.textContent = reply;
      setStage("ready");
      if (voice?.active) voice.speak(reply);
    } catch (err) {
      if (destroyed) return;
      pending.remove();
      area.value = message;
      typing.open = true;
      try { voice?.stop(); } catch { /* already stopped */ }
      syncVoice();
      setStage("error", "Scout could not reply.");
      status.textContent = err instanceof TypeError ? "Connection lost. Send your message again when you’re online." : err.message;
    } finally {
      send.disabled = false;
      syncVoice();
      area.readOnly = false;
      if (!destroyed && typing.open && !voice?.active && document.activeElement === document.body) area.focus({ preventScroll: true });
    }
  });

  function cleanup() {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener("pagehide", cleanup);
    try { voice?.destroy(); } catch { /* detached */ }
    voice = null;
  }
  window.addEventListener("pagehide", cleanup);

  if (!turns.length) openScout();

  const stored = readStore("interview", scope, {});
  const drafts = stored.drafts && typeof stored.drafts === "object" && !Array.isArray(stored.drafts)
    ? { ...stored.drafts }
    : {};
  const saved = stored.saved && typeof stored.saved === "object" && !Array.isArray(stored.saved)
    ? { ...stored.saved }
    : {};
  const questions = interviewQuestions(ctx.analysis).filter(q => drafts[q.key] || saved[q.key]);
  if (!questions.length) return cleanup;
  const list = el("ol", { class: "career-list" });
  const persistLegacy = () => writeStore("interview", scope, { drafts, saved });

  questions.forEach((question) => {
    const key = question.key;
    const existing = typeof saved[key] === "string" ? { text: saved[key], savedAt: 0 } : saved[key];
    const area = el("textarea", { rows: "3", maxlength: "2000", "aria-label": `Answer for ${question.skill || "question"}` });
    const draft = typeof drafts[key] === "string" ? drafts[key] : "";
    area.value = draft.trim() ? draft : (existing?.text || "");
    const note = el("span", {
      class: "note",
      text: existing?.text ? `Saved ${formatSaved(existing.savedAt)}` : "Not saved"
    });
    const consent = el("input", { type: "checkbox" });
    const save = el("button", { type: "button", class: "ghost", text: "Save answer" });
    save.disabled = true;
    consent.addEventListener("change", () => {
      save.disabled = !consent.checked;
    });
    area.addEventListener("input", () => {
      drafts[key] = area.value;
      persistLegacy();
      note.textContent = saved[key] ? "Edited, not saved" : "Not saved";
    });
    save.addEventListener("click", async () => {
      const text = area.value.replace(/\s+/g, " ").trim();
      if (text.length < 20) {
        status.textContent = "Write at least a sentence before saving.";
        area.focus();
        return;
      }
      if (!consent.checked) return;
      if (!ctx.saveEvidence) {
        status.textContent = "Saving is not available on this page.";
        return;
      }
      save.disabled = true;
      try { await ctx.saveEvidence(text); }
      catch { status.textContent = "Could not save this answer. Try again."; save.disabled = false; return; }
      consent.checked = false;
      saved[key] = { text, savedAt: Date.now() };
      delete drafts[key];
      persistLegacy();
      note.textContent = `Saved ${formatSaved(Date.now())}`;
      status.textContent = "Answer added to your evidence library.";
    });
    list.append(el("li", { class: "career-item" }, [
      el("p", { class: "career-question", text: question.prompt }),
      el("p", { class: "note", text: [question.skill, question.status === "strength" ? "strength" : `${question.status} requirement`].filter(Boolean).join(" · ") }),
      area,
      el("div", { class: "career-actions" }, [
        el("label", { class: "career-consent" }, [consent, el("span", { text: "Add this answer to my evidence library." })]),
        save,
        note
      ])
    ]));
  });

  root.append(el("details", {}, [el("summary", { text: "Your earlier practice answers" }), list]));
  return cleanup;
}

function formatSaved(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return "earlier";
  return new Date(time).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function mountChanges(root, ctx, scope) {
  root.append(careerHead(
    "What changed",
    "Two reports for the same role, matched requirement by requirement. Added and removed rows were not matched."
  ));
  const pool = poolEntries(ctx.analysis, ctx.history);
  const groups = sameRoleGroups(pool.map((entry) => entry.report));
  if (!groups.length) {
    root.append(empty("This needs two reports for the same role. Re-run the posting after you update the résumé."));
    return;
  }
  const entryOf = new Map(pool.map((entry) => [entry.report, entry]));
  for (const group of groups) {
    group.entries = group.reports.map((report) => entryOf.get(report)).filter(Boolean);
  }

  const stored = readStore("changes", scope, {});
  let role = groups.some((group) => group.key === stored.role)
    ? stored.role
    : groups.find((group) => group.key === roleKey(ctx.analysis))?.key || groups[0].key;
  let group = groups.find((item) => item.key === role) || groups[0];
  const defaults = (target) => {
    const currentId = String(ctx.analysis?.id || "");
    const current = currentId ? target.entries.find((entry) => entry.id === currentId) : null;
    if (current) {
      const revisionBase = String(current.report?.revisionOf || "");
      const baseEntry = revisionBase ? target.entries.find((entry) => entry.id === revisionBase) : null;
      if (baseEntry) return { base: baseEntry.id, next: current.id };
      const other = target.entries.find((entry) => entry.id !== current.id);
      if (other) {
        const [earlier, later] = pairValue(current) <= pairValue(other) ? [current, other] : [other, current];
        return { base: earlier.id, next: later.id };
      }
    }
    return { base: target.entries[1]?.id || "", next: target.entries[0]?.id || "" };
  };
  let ids = defaults(group);
  if (stored.role === group.key) {
    const available = new Set(group.entries.map((entry) => entry.id));
    if (available.has(stored.base)) ids.base = stored.base;
    if (available.has(stored.next)) ids.next = stored.next;
  }

  const status = statusNode();
  const out = el("div", { class: "career-diff" });
  const roleId = nextId("career-role");
  const baseId = nextId("career-base");
  const laterId = nextId("career-later");
  const roleSelect = el("select", { id: roleId });
  const baseSelect = el("select", { id: baseId });
  const laterSelect = el("select", { id: laterId });

  function fill(select, options) {
    select.replaceChildren();
    for (const [value, label] of options) select.append(el("option", { value, text: label }));
  }

  function fillRoles() {
    fill(roleSelect, groups.map((item) => [item.key, `${item.label} · ${item.entries.length}`]));
    roleSelect.value = role;
  }

  function fillReports() {
    const options = group.entries.map((entry) => [
      entry.id,
      reportPicked(entry.report)
    ]);
    fill(baseSelect, options);
    fill(laterSelect, options);
    baseSelect.value = ids.base;
    laterSelect.value = ids.next;
  }

  function persist() {
    writeStore("changes", scope, { role, base: ids.base, next: ids.next });
  }

  function renderDiff() {
    const first = group.entries.find((entry) => entry.id === ids.base);
    const second = group.entries.find((entry) => entry.id === ids.next);
    out.replaceChildren();
    if (!first || !second) {
      out.append(empty("Choose two reports for this role."));
      return;
    }
    if (first.id === second.id) {
      out.append(empty("Choose two different reports."));
      return;
    }
    const [earlier, later] = pairValue(first) <= pairValue(second) ? [first, second] : [second, first];
    if (earlier.id !== first.id) {
      out.append(el("p", { class: "hint", text: "Reports are ordered by date; the diff runs from the earlier report to the later one." }));
    }
    const diff = diffReports(earlier.report, later.report);
    const before = fitCounts(earlier.report);
    const after = fitCounts(later.report);

    out.append(el("article", { class: "career-card career-summary" }, [
      el("div", { class: "career-card-head" }, [
        el("div", {}, [
          el("h3", { text: roleLabel(later.report) }),
          el("p", { class: "note", text: `${reportDate(earlier.report) || "undated"} → ${reportDate(later.report) || "undated"}` })
        ]),
        el("span", { class: "career-score" }, [
          String(diff.scoreAfter),
          el("small", { text: `/100 · was ${diff.scoreBefore}` })
        ])
      ]),
      el("div", { class: "career-counts" }, [
        statusChip("met", `met ${after.met}${after.met === before.met ? "" : ` (was ${before.met})`}`),
        statusChip("partial", `partial ${after.partial}${after.partial === before.partial ? "" : ` (was ${before.partial})`}`),
        statusChip("missing", `missing ${after.missing}${after.missing === before.missing ? "" : ` (was ${before.missing})`}`)
      ]),
      el("span", {
        class: "career-best",
        text: `${diff.delta >= 0 ? "+" : ""}${diff.delta} points`
      })
    ]));

    if (diff.changed.length) {
      out.append(careerSection("changed requirements", String(diff.changed.length), el("ol", { class: "career-list" },
        diff.changed.map((item) => el("li", { class: "career-diff-row" }, [
          el("div", { class: "career-gap-head" }, [
            el("strong", { text: item.after.skill || item.before.skill || requirementText(item.after) }),
            tag(kindLabel(item.after)),
            item.statusChanged ? statusTransition(item.before.status, item.after.status) : statusChip(item.after.status)
          ]),
          requirementText(item.before) !== requirementText(item.after)
            ? el("div", {}, [quoteLine("Before", requirementText(item.before)), quoteLine("Now", requirementText(item.after))])
            : el("blockquote", { class: "quote", text: requirementText(item.after) }),
          item.evidenceChanged
            ? el("div", {}, [quoteLine("Evidence before", item.before.evidence), quoteLine("Evidence now", item.after.evidence)])
            : null
        ]))
      )));
    }

    if (diff.added.length) {
      out.append(careerSection("only in the later report", String(diff.added.length), el("ol", { class: "career-list" },
        diff.added.map((req) => singleDiffRow(req, "Not in the earlier report."))
      )));
    }
    if (diff.removed.length) {
      out.append(careerSection("only in the earlier report", String(diff.removed.length), el("ol", { class: "career-list" },
        diff.removed.map((req) => singleDiffRow(req, "Not in the later report."))
      )));
    }
    if (diff.unchanged.length) {
      out.append(el("details", { class: "career-unchanged" }, [
        el("summary", { text: `${diff.unchanged.length} unchanged requirement${diff.unchanged.length === 1 ? "" : "s"}` }),
        el("ul", { class: "career-list" }, diff.unchanged.map((item) => el("li", { class: "career-item" }, [
          el("div", { class: "career-gap-head" }, [
            el("strong", { text: item.after.skill || requirementText(item.after) }),
            statusChip(item.after.status)
          ]),
          el("blockquote", { class: "quote", text: requirementText(item.after) }),
          item.after.evidence ? quoteLine("Evidence", item.after.evidence) : null
        ])))
      ]));
    }
    if (!diff.matched.length && !diff.added.length && !diff.removed.length) {
      out.append(el("p", { class: "hint", text: "Neither report has requirement details, so only the score can be compared." }));
    } else if (!diff.changed.length && !diff.added.length && !diff.removed.length) {
      out.append(el("p", { class: "hint", text: "No requirement status or evidence changed between these reports." }));
    }
  }

  function singleDiffRow(req, note) {
    return el("li", { class: "career-diff-row" }, [
      el("div", { class: "career-gap-head" }, [
        el("strong", { text: req.skill || requirementText(req) }),
        tag(kindLabel(req)),
        statusChip(req.status)
      ]),
      el("blockquote", { class: "quote", text: requirementText(req) }),
      el("p", { class: "note", text: note }),
      req.evidence ? quoteLine("Evidence", req.evidence) : null
    ]);
  }

  roleSelect.addEventListener("change", () => {
    role = roleSelect.value;
    group = groups.find((item) => item.key === role) || groups[0];
    ids = defaults(group);
    fillReports();
    persist();
    status.textContent = "";
    renderDiff();
  });
  const onPick = () => {
    ids = { base: baseSelect.value, next: laterSelect.value };
    persist();
    status.textContent = "";
    renderDiff();
  };
  baseSelect.addEventListener("change", onPick);
  laterSelect.addEventListener("change", onPick);

  fillRoles();
  fillReports();

  const field = (label, control, id) => el("div", { class: "career-field" }, [
    el("label", { for: id, text: label }),
    control
  ]);

  root.append(
    el("div", { class: "career-selects" }, [
      field("role", roleSelect, roleId),
      field("first report", baseSelect, baseId),
      field("second report", laterSelect, laterId)
    ]),
    status,
    out
  );
  renderDiff();
}

export function mountCareer(root, page, ctx = {}) {
  if (!root || typeof root.replaceChildren !== "function") return;
  root.replaceChildren();
  if (typeof root.classList?.add === "function") root.classList.add("career");
  const data = ctx && typeof ctx === "object" ? ctx : {};
  const pageName = String(page || "");
  const mount = {
    library: mountLibrary,
    compare: mountCompare,
    conditions: mountConditions,
    interview: mountInterview,
    changes: mountChanges
  }[pageName];
  if (!mount) {
    root.append(empty("Unknown career page."));
    return;
  }
  const scope = String(data.analysis?.id || "current");
  return mount(root, data, scope);
}
