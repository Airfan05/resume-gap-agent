import {
  loadProfile,
  saveProfile,
  clearProfile,
  loadIdentity,
  saveIdentity,
  resolveIdentity,
  syncResumeName,
  withResumeText
} from "/profile.js";
import { splitSections, joinSections } from "/sections.js";
import { resumeDetails } from "/resume-details.js";

const $ = (id) => document.getElementById(id);
const FIELDS = ["displayName", "targetRole"];
const FACTS = [
  ["headline", "Résumé headline"], ["location", "Location"], ["years", "Years of experience"],
  ["skills", "Skills"], ["education", "Education"], ["emails", "Email addresses"],
  ["phones", "Phone numbers"], ["links", "Links"]
];

let profile = null;
let details = null;
let manual = {};
let identity = { displayName: "", targetRole: "" };
let prefill = { displayName: "", targetRole: "" };
let sections = [];
// One counter orders every load and write: a late response must never win.
let generation = 0;
let writing = false;

const asText = (value) => String(value ?? "");

function el(tag, attrs = {}) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function status(text, bad = false) {
  const node = $("status");
  node.textContent = text;
  node.style.color = bad ? "var(--missing)" : "";
}

function humanTitle(value) {
  const trimmed = asText(value).trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : "Section";
}

function sectionLabel(index) {
  const heading = sections[index]?.heading;
  if (heading === "header") return "Header, before the first heading";
  if (heading === "resume" && sections.length === 1) return "Whole resume, no section headings found";
  return sections[index]?.label || humanTitle(heading);
}

function refillIdentity(force) {
  for (const key of FIELDS) {
    const input = $(key);
    const next = asText(identity[key]);
    // Keep a field the reader is editing; refresh one they never touched.
    if (force || input.value === prefill[key]) {
      input.value = next;
      prefill[key] = next;
    }
  }
}

function renderIdentity() {
  const name = asText(identity.displayName).trim();
  const role = asText(identity.targetRole).trim();
  const nameNode = $("identityName");
  const roleNode = $("identityRole");
  nameNode.textContent = name || "No name yet";
  roleNode.textContent = role || "No target role yet";
  nameNode.classList.toggle("is-empty", !name);
  roleNode.classList.toggle("is-empty", !role);

  const source = [];
  if ("displayName" in manual) source.push(manual.displayName ? "Name set by you" : "Name cleared by you");
  else if (name) source.push("Name read from your resume");
  if ("targetRole" in manual) source.push(manual.targetRole ? "Target role set by you" : "Target role cleared by you");
  else if (role) source.push("Target role taken from your resume headline");
  $("identitySource").textContent = source.join(" · ");
}

function renderFacts() {
  const card = $("resumeFacts");
  const list = $("facts");
  list.replaceChildren();
  if (!details) {
    card.hidden = true;
    return;
  }
  const effective = { ...details, ...profile.factOverrides };
  const rows = [["Name", identity.displayName], ...FACTS.map(([key, label]) => [label, effective[key]])];
  for (const [label, value] of rows) {
    const content = Array.isArray(value) ? value.join("\n") : asText(value);
    if (!content.trim()) continue;
    const term = el("dt");
    term.textContent = label;
    const detail = el("dd");
    detail.textContent = content;
    list.append(term, detail);
  }
  card.hidden = false;
}

function editFacts() {
  if (!profile || writing || openEditors()) return;
  const wrap = $("factFields");
  wrap.replaceChildren();
  for (const [key, title] of FACTS) {
    const value = profile.factOverrides?.[key] ?? details[key];
    const multiple = Array.isArray(details[key]);
    const id = "pf-fact-" + key;
    const label = el("label", { for: id });
    label.textContent = title + (multiple ? " (one per line)" : "");
    const input = multiple || key === "education" ? el("textarea", { id, rows: "3" }) : el("input", { id });
    input.value = Array.isArray(value) ? value.join("\n") : asText(value);
    wrap.append(label, input);
  }
  $("factEditor").hidden = false;
  $("facts").hidden = true;
  $("editFacts").hidden = true;
  syncSaveIdentity();
  wrap.querySelector("input,textarea").focus();
}

function closeFacts() {
  $("factEditor").hidden = true;
  $("facts").hidden = false;
  $("editFacts").hidden = false;
  syncSaveIdentity();
}

async function saveFacts(event) {
  event.preventDefault();
  if (writing || !profile) return;
  const overrides = {};
  for (const [key] of FACTS) {
    const input = $("pf-fact-" + key).value.trim();
    const value = Array.isArray(details[key]) ? input.split("\n").map(s => s.trim()).filter(Boolean) : input;
    const base = Array.isArray(details[key]) ? details[key] : asText(details[key]);
    if (JSON.stringify(base) !== JSON.stringify(value)) overrides[key] = value;
  }
  const updated = { ...profile, factOverrides: overrides };
  const token = ++generation;
  writing = true;
  try {
    await saveProfile(updated);
    if (token !== generation) return;
    profile = updated;
    identity = resolveIdentity(manual, { ...details, ...overrides });
    refillIdentity(false);
    renderIdentity();
    closeFacts();
    renderFacts();
    $("editFacts").focus();
    status("Profile summary saved.");
  } catch {
    status("Could not save this summary. Your edits are still here.", true);
  } finally { writing = false; }
}

function renderResumeHead() {
  const saved = Boolean(profile?.text);
  $("profileName").textContent = saved ? profile.name || "Saved resume" : "No resume saved";
  $("profileMeta").textContent = saved
    ? `${profile.text.length.toLocaleString()} characters${profile.savedAt ? `, saved ${new Date(profile.savedAt).toLocaleDateString()}` : ""}`
    : "";
  $("forgetProfile").disabled = !saved;
  $("sectionsHint").hidden = !saved;
}

function areaFor(index) {
  return $(`pf-editor-${index}`)?.querySelector("textarea") || null;
}

function draftBody(index) {
  const area = areaFor(index);
  return area ? area.value : sections[index]?.body || "";
}

function collectText() {
  return joinSections(sections.map((section, index) => ({ ...section, body: draftBody(index) })));
}

function openEditors() {
  return Boolean($("profileSections").querySelector(".pf-editor:not([hidden])"));
}

function hasDraft() {
  return sections.some((section, index) => {
    const editor = $(`pf-editor-${index}`);
    const area = editor?.querySelector("textarea");
    return Boolean(area && !editor.hidden && area.value !== section.body);
  });
}

function syncSaveIdentity() {
  const editing = openEditors() || !$("factEditor").hidden;
  $("saveIdentity").disabled = editing;
  $("editFacts").disabled = openEditors();
  for (const button of $("profileSections").querySelectorAll(".pf-section-head button")) button.disabled = editing;
  $("saveIdentityNote").hidden = !editing;
}

function sectionCard(section, index) {
  const card = el("section", { class: "pf-section" });
  card.dataset.index = String(index);
  const head = el("div", { class: "pf-section-head" });
  const title = el("h3", { class: "pf-section-title", id: `pf-title-${index}` });
  title.textContent = sectionLabel(index);
  title.tabIndex = -1;
  const edit = el("button", {
    class: "ghost",
    type: "button",
    "aria-expanded": "false",
    "aria-controls": `pf-editor-${index}`
  });
  edit.textContent = "Edit";
  card.setAttribute("aria-labelledby", title.id);
  head.append(title, edit);

  const body = el("p", { class: "pf-body", id: `pf-body-${index}` });
  body.textContent = section.body || "No text under this heading.";
  if (!section.body) body.classList.add("is-empty");

  const editor = el("div", { class: "pf-editor", id: `pf-editor-${index}` });
  editor.hidden = true;
  const area = el("textarea", {
    rows: String(Math.min(14, Math.max(4, section.body.split("\n").length + 1))),
    "aria-label": `${title.textContent} text`,
    spellcheck: "true"
  });
  area.value = section.body;
  const actions = el("div", { class: "pf-actions" });
  const save = el("button", { class: "ghost", type: "button" });
  save.textContent = "Save";
  const cancel = el("button", { class: "ghost", type: "button" });
  cancel.textContent = "Cancel";
  actions.append(save, cancel);
  editor.append(area, actions);

  const close = () => {
    editor.hidden = true;
    body.hidden = false;
    edit.hidden = false;
    edit.setAttribute("aria-expanded", "false");
    syncSaveIdentity();
  };

  edit.addEventListener("click", () => {
    editor.hidden = false;
    body.hidden = true;
    edit.hidden = true;
    edit.setAttribute("aria-expanded", "true");
    area.focus();
    syncSaveIdentity();
  });

  cancel.addEventListener("click", () => {
    area.value = section.body;
    close();
    edit.focus();
  });

  save.addEventListener("click", () => saveText(index, save));

  card.append(head, body, editor);
  return card;
}

function renderSections() {
  const wrap = $("profileSections");
  wrap.replaceChildren();
  const saved = Boolean(profile?.text);
  wrap.hidden = !saved;
  $("sectionsEmpty").hidden = saved;
  if (saved) sections.forEach((section, index) => wrap.append(sectionCard(section, index)));
  syncSaveIdentity();
}

function renderAll() {
  closeFacts();
  renderIdentity();
  renderFacts();
  renderResumeHead();
  renderSections();
}

async function saveText(index, button) {
  if (writing || !profile?.text) return;
  const token = ++generation;
  const text = collectText();
  const candidate = withResumeText(profile, text);
  const editedIdentity = Object.hasOwn(manual, "displayName") && details.displayName !== candidate.details.displayName &&
    ["header", "resume"].includes(sections[index].heading) ? { ...manual, displayName: candidate.details.displayName } : null;
  writing = true;
  button.disabled = true;
  status("Saving your text...");
  try {
    if (editedIdentity) await saveIdentity(editedIdentity, candidate);
    else await saveProfile(candidate);
    if (token !== generation) return;
    profile = candidate;
    if (editedIdentity) manual = editedIdentity;
    details = candidate.details;
    sections = splitSections(text, true);
    identity = resolveIdentity(manual, { ...details, ...profile?.factOverrides });
    refillIdentity(false);
    renderAll();
    status("Text saved. The analyser will use this version.");
    ($(`pf-title-${index}`) || $("profileSections").querySelector(".pf-section-title"))?.focus();
  } catch {
    if (token !== generation) return;
    // The textarea keeps the draft; only the saved copy failed.
    status("Could not save your text. Your edits are still here, try Save again.", true);
    button.disabled = false;
    syncSaveIdentity();
  } finally {
    writing = false;
  }
}

async function saveDetails() {
  if (writing) return;
  if (openEditors()) {
    status("Save or cancel the text edit above first.", true);
    return;
  }
  const entered = {
    displayName: $("displayName").value.trim(),
    targetRole: $("targetRole").value.trim()
  };
  const changed = {};
  for (const key of FIELDS) if (entered[key] !== prefill[key]) changed[key] = entered[key];
  if (Object.keys(changed).length === 0) {
    status("No changes to save.");
    return;
  }

  const token = ++generation;
  const button = $("saveIdentity");
  writing = true;
  button.disabled = true;
  status("Saving your details...");

  // The target role is a preference; only a name change corrects the resume.
  let corrected = null;
  let correctionFailed = false;
  if ("displayName" in changed && profile?.text) {
    try {
      const nextText = syncResumeName(profile.text, changed.displayName);
      if (nextText !== profile.text) {
        corrected = { ...profile, text: nextText, details: resumeDetails(nextText), savedAt: Date.now() };
      }
    } catch {
      correctionFailed = true;
    }
  }

  try {
    // One transaction, so the name and the text it corrects land together.
    await saveIdentity({ ...manual, ...changed }, corrected || undefined);
    if (token !== generation) return;
    manual = { ...manual, ...changed };
    if (corrected) {
      profile = corrected;
      details = corrected.details;
      sections = splitSections(corrected.text, true);
    }
    identity = resolveIdentity(manual, { ...details, ...profile?.factOverrides });
    refillIdentity(true);
    renderAll();
    if (correctionFailed) status("Details saved, but the name in your resume could not be corrected.", true);
    else if (corrected) status("Details saved and the name in your resume updated.");
    else status("Details saved.");
  } catch {
    if (token === generation) status("Could not save your details. Your entries are still here.", true);
  } finally {
    writing = false;
    syncSaveIdentity();
  }
}

function applySaved(saved, savedManual) {
  profile = saved && saved.text ? saved : null;
  manual = savedManual && typeof savedManual === "object" ? savedManual : {};
  // Always reparse the saved text; a stored details object may be stale.
  details = profile ? resumeDetails(profile.text) : null;
  sections = profile ? splitSections(profile.text, true) : [];
  identity = resolveIdentity(manual, { ...details, ...profile?.factOverrides });
  refillIdentity(true);
  renderAll();
}

async function boot() {
  const token = ++generation;
  status("Opening your profile...");
  try {
    const [saved, savedManual] = await Promise.all([loadProfile(), loadIdentity().catch(() => ({}))]);
    if (token !== generation) return;
    applySaved(saved, savedManual);
    status("");
  } catch {
    if (token === generation) status("Could not open the saved profile.", true);
  }
}

async function ingest(file) {
  const token = ++generation;
  status("Reading the file...");
  try {
    const body = new FormData();
    body.append("resume", file);
    const res = await fetch("/api/resume/text", { method: "POST", body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not read that file.");
    const text = asText(data.text);
    if (!text.trim()) throw new Error("That file had no readable text.");
    const candidate = { name: data.name || "", text, savedAt: Date.now(), details: resumeDetails(text) };
    if (token !== generation) return;
    await saveProfile(candidate);
    if (token !== generation) return;
    profile = candidate;
    details = candidate.details;
    sections = splitSections(text, true);
    identity = resolveIdentity(manual, { ...details, ...profile?.factOverrides });
    refillIdentity(true);
    renderAll();
    status("Resume saved and profile updated.");
  } catch (error) {
    if (token === generation) status(error?.message || "Could not read that file.", true);
  }
}

async function forget() {
  const token = ++generation;
  try {
    await clearProfile();
    if (token !== generation) return;
    profile = null;
    details = null;
    sections = [];
    identity = resolveIdentity(manual, {}) || {};
    refillIdentity(true);
    renderAll();
    status("Saved resume removed.");
  } catch {
    if (token === generation) status("Could not remove the saved resume from this browser.", true);
  }
}

$("saveIdentity").addEventListener("click", () => saveDetails());
$("editFacts").addEventListener("click", editFacts);
$("cancelFacts").addEventListener("click", () => { closeFacts(); $("editFacts").focus(); });
$("factEditor").addEventListener("submit", saveFacts);

$("resumeFile").addEventListener("change", async () => {
  const file = $("resumeFile").files?.[0];
  if (!file) return;
  await ingest(file);
  $("resumeFile").value = "";
});

$("forgetProfile").addEventListener("click", () => forget());

window.addEventListener("beforeunload", (event) => {
  if (!hasDraft()) return;
  event.preventDefault();
  event.returnValue = "";
});

boot();
