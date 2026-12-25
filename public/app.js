import { acceptReport, resetWorkspace, navigateWorkspace, initWorkspace } from "/workspace.js";
import { saveProfile, loadProfile, clearProfile, loadIdentity, resolveIdentity, withResumeText } from "/profile.js";
import { splitSections, joinSections } from "/sections.js";
import { resumeDetails } from "/resume-details.js";

const $ = (id) => document.getElementById(id);
let profile = null;
let manualIdentity = {};
let pendingIngest = null;
let ingestGeneration = 0;
let editSections = [];

const MARK = { met: "✓", partial: "~", missing: "✗" };

const STAGES = [
  "reading the resume",
  "pulling requirements from the posting",
  "checking claims against the resume",
  "mapping skills to checked courses",
  "writing the plan"
];

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child !== null && child !== undefined) node.append(child);
  }
  return node;
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("rga-theme", theme);
  const night = theme === "night";
  const btn = $("themeBtn");
  btn.setAttribute("aria-pressed", String(night));
  btn.setAttribute("aria-label", night ? "Switch to day mode" : "Switch to night mode");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", night ? "#0a1228" : "#14254d");
}

function initTheme() {
  setTheme(localStorage.getItem("rga-theme") || "day");
  $("themeBtn").addEventListener("click", () => {
    setTheme(document.documentElement.dataset.theme === "night" ? "day" : "night");
  });
}

function initHealth() {
  fetch("/api/health")
    .then((r) => r.json())
    .then((h) => {
      $("modelChip").textContent = h.model || "model unknown";
      $("footModel").textContent = h.model || "";
      if (h.auth) $("signout").hidden = false;
    })
    .catch(() => {
      $("modelChip").textContent = "server offline";
    });
}

function initSwitches() {
  for (const button of document.querySelectorAll(".switch button")) {
    button.addEventListener("click", () => {
      const group = button.dataset.group;
      for (const sibling of document.querySelectorAll(`.switch button[data-group="${group}"]`)) {
        sibling.setAttribute("aria-pressed", String(sibling === button));
      }
      for (const panel of document.querySelectorAll(`[data-panel^="${group}-"]`)) {
        panel.hidden = panel.dataset.panel !== `${group}-${button.dataset.mode}`;
      }
    });
  }
}

function showMode(group, mode) {
  for (const button of document.querySelectorAll(`.switch button[data-group="${group}"]`)) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  for (const panel of document.querySelectorAll(`[data-panel^="${group}-"]`)) {
    panel.hidden = panel.dataset.panel !== `${group}-${mode}`;
  }
}

function initFile() {
  const input = $("resume");
  const label = $("fileLabel");
  const zone = $("dropzone");
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    label.textContent = file ? file.name : "No file chosen";
    zone.classList.toggle("has-file", Boolean(file));
    if (file) {
      try {
        await ingestFile(file);
      } catch (err) {
        showError(err.message || "Could not read that file.");
      }
    }
  });
  for (const type of ["dragenter", "dragover"]) {
    zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.add("dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    zone.addEventListener(type, () => zone.classList.remove("dragging"));
  }
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    if (event.dataTransfer?.files?.length) {
      input.files = event.dataTransfer.files;
      input.dispatchEvent(new Event("change"));
    }
  });
}

function emitIsland(text, busy = false) {
  window.dispatchEvent(new CustomEvent("rga:status", { detail: { text, busy } }));
}

function countUp(node, target) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    node.textContent = String(target);
    return;
  }
  const started = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - started) / 650);
    node.textContent = String(Math.round(target * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function startProgress() {
  $("idle").hidden = true;
  $("report").hidden = true;
  $("progress").hidden = false;
  document.querySelector(".output").setAttribute("aria-busy", "true");
  let step = 0;
  $("progressLabel").textContent = STAGES[0];
  $("progressFill").style.width = "8%";
  emitIsland(STAGES[0], true);
  return setInterval(() => {
    step = Math.min(step + 1, STAGES.length - 1);
    $("progressLabel").textContent = STAGES[step];
    $("progressFill").style.width = `${8 + step * 20}%`;
    emitIsland(STAGES[step], true);
  }, 2500);
}

function stopProgress(timer) {
  clearInterval(timer);
  $("progress").hidden = true;
  $("progressFill").style.width = "8%";
  document.querySelector(".output").setAttribute("aria-busy", "false");
  emitIsland(null, false);
}

function showError(message) {
  const box = $("formError");
  box.replaceChildren(document.createTextNode(message));
  if (/blocks automated reading|Almost no text/i.test(message)) {
    box.append(el("a", { href: "/capture", class: "hint-link", text: " Capture the page you are viewing." }));
  }
  box.hidden = false;
  emitIsland("Could not analyse", false);
}

function loadCapturedJob() {
  if (!location.hash.startsWith("#job=")) return;
  try {
    const text = decodeURIComponent(location.hash.slice("#job=".length));
    if (text.trim().length < 200) return;
    $("jobText").value = text.slice(0, 200000);
    showMode("job", "text");
    $("formError").hidden = true;
    history.replaceState(null, "", location.pathname);
    $("jobText").focus();
  } catch {
    /* a malformed fragment is ignored */
  }
}

function resourceRow(resource) {
  return el("a", { class: "resource", href: resource.url, target: "_blank", rel: "noopener noreferrer" }, [
    el("span", { class: "prov", text: resource.provider }),
    el("span", { class: "title", text: resource.title }),
    resource.rating
      ? el("span", {
          class: "rating",
          title: `${resource.provider} rating${resource.ratingCheckedAt ? `, checked ${resource.ratingCheckedAt}` : ""}`,
          text: `${resource.rating.toFixed(1)}${resource.ratings ? ` (${formatCount(resource.ratings)})` : ""}`
        })
      : null,
    resource.relatedSkill ? el("span", { class: "tag", text: `related: ${resource.relatedSkill}` }) : null,
    resource.free ? el("span", { class: "tag", text: "free" }) : null,
    el("svg", { viewBox: "0 0 24 24", width: "13", height: "13", "aria-hidden": "true" }, [
      Object.assign(document.createElementNS("http://www.w3.org/2000/svg", "path"), {
        d: "M7 17 17 7M9 7h8v8",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.7",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      })
    ])
  ]);
}

function gapRow(gap, index, choices, refreshPlan, requirement) {
  const isSkill = !gap.kind || gap.kind === "skill";
  const body = el("div", {}, [
    el("div", { class: "gap-top" }, [
      el("h4", { text: gap.skill }),
      el("span", { class: "weight", text: gap.status === "partial" ? "Partial evidence" : "No evidence found" })
    ]),
    gap.requirement ? el("blockquote", { class: "quote", text: gap.requirement }) : null,
    requirement?.evidence ? el("p", { class: "why", text: `In your résumé: “${requirement.evidence}”` }) : null
  ]);
  if (isSkill) {
    const note = el("textarea", { rows: 2, "aria-label": `Experience with ${gap.skill}`, placeholder: "Describe a project, your contribution and the result." });
    const evidence = el("div", { hidden: true }, [note]);
    const learn = el("div", { hidden: true }, [
      el("p", { text: `Practise ${gap.skill} in a small project and record what you built.` }),
      (gap.resources || []).length ? el("div", { class: "resources" }, gap.resources.map(resourceRow)) : el("p", { class: "hint", text: "No verified course is listed for this skill yet." })
    ]);
    const buttons = el("div", { class: "path-buttons", role: "group", "aria-label": `Next step for ${gap.skill}` });
    for (const [mode, label] of [["evidence", "I’ve done this"], ["learn", "I need to learn this"]]) {
      buttons.append(el("button", { type: "button", class: "ghost", text: label, "aria-pressed": "false", onclick: (event) => {
        choices.set(index, { mode, note: note.value.trim() });
        for (const button of buttons.children) button.setAttribute("aria-pressed", String(button === event.currentTarget));
        evidence.hidden = mode !== "evidence";
        learn.hidden = mode !== "learn";
        if (!evidence.hidden) note.focus();
        refreshPlan();
      } }));
    }
    note.addEventListener("input", () => {
      choices.set(index, { mode: "evidence", note: note.value.trim() });
      refreshPlan();
    });
    body.append(buttons, evidence, learn);
  } else {
    body.append(el("p", { text: "Check whether you meet this condition and add the relevant detail if it applies." }));
  }
  return el("div", { class: "gap", id: `gap-${index}`, style: `--delay:${Math.min(index, 12) * 32}ms`, dataset: { status: gap.status } }, [
    el("span", { class: "mark", "aria-hidden": "true", text: MARK[gap.status] }), body
  ]);
}

function section(title, meta, body) {
  return el("section", { class: "section" }, [
    el("div", { class: "section-head" }, [el("h3", { text: title }), meta ? el("span", { class: "note", text: meta }) : null]),
    body
  ]);
}

function download(analysis) {
  const blob = new Blob([JSON.stringify(analysis, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: `${analysis.id}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function render(analysis, source = null) {
  const report = $("report");
  $("idle").hidden = true;
  $("progress").hidden = true;
  document.querySelector(".layout").classList.add("has-report");
  report.replaceChildren();

  const total = Math.max(1, analysis.requirements.length);
  const pct = (n) => `${(n / total) * 100}%`;

  const choices = new Map();
  const planList = el("ol", { class: "chosen-actions" });
  function refreshPlan() {
    planSection.hidden = !choices.size;
    if (revise) revise.hidden = ![...choices.values()].some(choice => choice.mode === "evidence" && choice.note);
    manual.hidden = true;
    feedback.textContent = "";
    planList.replaceChildren();
    for (const [index, choice] of choices) {
      const gap = analysis.gaps[index];
      const skill = gap.skill;
      const action = choice.mode === "learn"
        ? `Practise ${skill} and document the result.`
        : `Add evidence for ${skill}: ${choice.note || "describe a real project and your contribution"}`;
      const item = el("li", { text: action });
      const resource = gap.resources?.[0];
      if (choice.mode === "learn" && resource) {
        item.append(" ", el("a", { href: resource.url, text: resource.title, target: "_blank", rel: "noopener noreferrer" }));
      }
      planList.append(item);
    }
  }
  const head = el("div", { class: "report-head" }, [
    el("div", {}, [el("h2", { text: analysis.job.title }), el("p", { class: "meta", text: [analysis.job.company, `${analysis.requirements.filter((r) => r.kind === "skill").length} skill requirements`].filter(Boolean).join(" · ") })])
  ]);
  const priority = analysis.gaps[0];
  const match = [...analysis.requirements].filter((r) => r.kind === "skill" && r.status === "met").sort((a, b) => b.importance - a.importance)[0];
  const summary = String(analysis.summary || "").trim();
  const shortAnswer = summary ? el("div", { class: "short-answer" }, [
    el("p", { class: "answer-label" }, [el("span", { class: "answer-dot", "aria-hidden": "true" }), "Short answer"]),
    el("p", { class: "answer-body", text: summary }),
    el("ul", { class: "answer-facts", "aria-label": "At a glance" }, [
      match ? el("li", {}, [el("span", { text: "Strongest evidence" }), el("b", { text: match.skill })]) : null,
      priority ? el("li", {}, [el("span", { text: "Biggest gap" }), el("b", { text: priority.skill })]) : null,
      el("li", {}, [el("span", { text: "Evidence coverage" }), el("b", { text: `${analysis.fit.score}/100` })])
    ].filter(Boolean))
  ]) : null;
  const next = el("div", { class: "next-step" }, [
    shortAnswer,
    el("h3", { text: priority ? `First, review ${priority.skill}` : "Prepare your strongest example" }),
    priority?.requirement ? el("blockquote", { class: "quote", text: priority.requirement }) : null,
    priority ? el("a", { href: "#gap-0", text: "Review the requirement ↓" }) : null
  ]);
  const scoreValue = el("span", { class: "score-value", text: "0" });
  const verdict = el("div", { class: "verdict" }, [
    el("div", { class: "score" }, [scoreValue, el("small", { text: "/100" })]),
    el("div", { class: "verdict-copy" }, [
      el("h3", { text: "Résumé evidence coverage" }),
      el("details", {}, [el("summary", { text: "How this is scored" }), el("p", { text: "The model marks each skill requirement and assigns an importance from 1 to 5. The score gives full credit for met requirements and half for partial evidence, weighted by importance. The bar counts each requirement once." }), el("p", { text: "Conditions such as location, availability and internship duration are not scored. They are listed under Must-haves." })]),
      el("div", { class: "composition" }, [
        el("div", { class: "split", role: "img", "aria-label": `${analysis.fit.met} met, ${analysis.fit.partial} partial, ${analysis.fit.missing} missing` }, [
          el("span", { class: "met", style: `width:${pct(analysis.fit.met)}` }),
          el("span", { class: "partial", style: `width:${pct(analysis.fit.partial)}` }),
          el("span", { class: "missing", style: `width:${pct(analysis.fit.missing)}` })
        ]),
        el("div", { class: "legend" }, [
          el("span", {}, [el("b", { text: String(analysis.fit.met) }), " met"]),
          el("span", {}, [el("b", { text: String(analysis.fit.partial) }), " partial"]),
          el("span", {}, [el("b", { text: String(analysis.fit.missing) }), " missing"])
        ])
      ])
    ])
  ]);

  const gaps = analysis.gaps.length
    ? el("div", { class: "gaps" }, analysis.gaps.map((gap, index) => gapRow(gap, index, choices, refreshPlan, analysis.requirements.find(req => req.text === gap.requirement && req.skill === gap.skill))))
    : el("p", { class: "why", text: "No gaps found against this posting. The plan below keeps the match sharp." });

  const strengths = analysis.strengths.length
    ? section(
        "what already lands",
        null,
        el("ul", { class: "strengths" }, analysis.strengths.map((s) =>
          el("li", {}, [
            el("span", { class: "mark", "aria-hidden": "true", text: "✓" }),
            el("span", {}, [el("strong", { text: s.skill }), s.evidence ? el("em", { text: ` ${s.evidence}` }) : null])
          ])
        ))
      )
    : null;

  const plan = section(
    "two-week plan",
    null,
    el("div", { class: "plan" }, analysis.plan.map((week) =>
      el("div", { class: "week" }, [
        el("h4", { text: `week ${week.week}` }),
        el("p", { text: week.focus }),
        el("ol", {}, week.actions.map((action) => el("li", { text: action })))
      ])
    ))
  );

  const foot = el("p", { class: "report-foot", text:
    `${analysis.model} · ${analysis.harness?.passes || 1} passes · ${analysis.harness?.corrections || 0} evidence corrections · ${(analysis.elapsedMs / 1000).toFixed(1)} s`
  });

  const feedback = el("span", { role: "status" });
  const manual = el("textarea", { hidden: true, readonly: "", "aria-label": "Action plan to copy" });
  const actions = el("div", { class: "plan-actions" }, [
    el("button", { class: "ghost", type: "button", text: "Copy action plan", onclick: async () => {
      const lines = [analysis.job.title];
      if (choices.size) {
        for (const item of planList.children) {
          lines.push(item.textContent);
          const link = item.querySelector("a");
          if (link) lines.push(link.href);
        }
      }
      else for (const week of analysis.plan) lines.push(`Week ${week.week} — ${week.focus}`, ...week.actions);
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        feedback.textContent = "Plan copied.";
        manual.hidden = true;
      } catch {
        manual.value = text;
        manual.hidden = false;
        manual.focus();
        manual.select();
        feedback.textContent = "Select and copy the plan below.";
      }
    } }), feedback, manual
  ]);
  const harnessNotes = Array.isArray(analysis.harness?.notes) ? analysis.harness.notes.filter(Boolean) : [];
  const checks = harnessNotes.length ? el("div", { class: "harness-notes" }, [
    el("p", { class: "note", text: "Checks the harness ran before scoring" }),
    el("ul", {}, harnessNotes.slice(0, 8).map((note) => el("li", { text: note })))
  ]) : null;
  const extras = el("details", {}, [el("summary", { text: "Report details" }), checks, foot,
    el("button", { class: "ghost", type: "button", text: "Download JSON", onclick: () => download(analysis) })]);
  const restart = el("button", { class: "ghost", type: "button", text: "new analysis", onclick: () => {
    history.replaceState(null, "", "/");
    resetWorkspace();
    document.querySelector(".layout").classList.remove("has-report");
    report.hidden = true;
    $("idle").hidden = false;
    $("submitBtn").focus();
    window.scrollTo(0, 0);
  } });
  const suggested = el("details", {}, [el("summary", { text: "Suggested schedule" }), plan]);
  next.append(el("button", { type: "button", class: "ghost", text: "Open revision coach", onclick: () => navigateWorkspace("coach") }));
  next.append(el("button", { type: "button", class: "ghost", text: "Talk this through with Scout", onclick: () => navigateWorkspace("interview") }));
  report.append(head, next, actions, verdict, section("Requirements to review", String(analysis.gaps.length), gaps));
  if (strengths) report.append(strengths);
  const planSection = section("Your action plan", null, planList);
  planSection.hidden = true;
  let revise;
  if (source) {
    revise = el("button", { type: "button", class: "ghost", text: "Review revised résumé", onclick: () => {
      const notes = [...choices.values()].filter(choice => choice.mode === "evidence" && choice.note).map(choice => choice.note);
      $("resumeText").value = [source.resume, ...notes].join("\n\n");
      showMode("resume", "text");
      if (source.jobUrl) $("jobUrl").value = source.jobUrl;
      else $("jobText").value = source.jobText;
      showMode("job", source.jobUrl ? "url" : "text");
      restart.click();
      $("resumeText").focus();
    } });
    planSection.append(revise);
    revise.hidden = true;

  }
  report.append(planSection, suggested, extras, restart);
  report.hidden = false;
  countUp(scoreValue, analysis.fit.score);
  Promise.resolve(acceptReport(analysis, source)).then(() => emitIsland("Report ready", false)).catch(() => {});
  const heading = head.querySelector("h2");
  heading.tabIndex = -1;
  heading.focus();
  window.scrollTo(0, 0);
}

async function loadSample() {
  const button = $("sampleBtn");
  button.disabled = true;
  try {
    const [resume, html] = await Promise.all([
      fetch("/fixtures/resume.txt").then((r) => r.text()),
      fetch("/fixtures/job-platform.html").then((r) => r.text())
    ]);
    const job = new DOMParser().parseFromString(html, "text/html").body.innerText.trim();
    $("resumeText").value = resume.trim();
    $("jobText").value = job;
    showMode("resume", "text");
    showMode("job", "text");
    $("formError").hidden = true;
    $("resumeText").focus();
  } catch {
    showError("Could not load the sample files.");
  } finally {
    button.disabled = false;
  }
}

function activeMode(group) {
  return document.querySelector(`.switch button[data-group="${group}"][aria-pressed="true"]`)?.dataset.mode;
}

function formatCount(value) {
  const number = Number(value) || 0;
  return number >= 1000 ? `${(number / 1000).toFixed(1)}k` : String(number);
}

function formatChars(value) {
  return `${Number(value || 0).toLocaleString()} characters`;
}

function renderProfile() {
  if (!profile?.text) {
    $("profile").hidden = true;
    $("profileEdit").hidden = true;
    $("editProfile").hidden = false;
    return;
  }
  $("profileName").textContent = profile.name || "saved resume";
  const effective = { ...profile.details, ...profile.factOverrides };
  const identity = resolveIdentity(manualIdentity, effective);
  const facts = profile.details
    ? [identity.targetRole, effective.years ? `${effective.years} years` : ""].filter(Boolean).join(" · ")
    : "";
  $("profileMeta").textContent = [
    identity.displayName,
    `${formatChars(profile.text.length)}${profile.savedAt ? `, saved ${new Date(profile.savedAt).toLocaleDateString()}` : ""}`,
    facts
  ].filter(Boolean).join(" · ");
  $("profile").hidden = false;
  $("fileLabel").textContent = "Replace file";
}

async function ingestFile(file) {
  const generation = ++ingestGeneration;
  const task = (async () => {
    const body = new FormData();
    body.append("resume", file);
    const res = await fetch("/api/resume/text", { method: "POST", body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not read that file.");
    // A newer selection wins; an older response must not overwrite it.
    if (generation !== ingestGeneration) return profile;
    profile = { name: data.name, text: data.text, savedAt: Date.now(), details: resumeDetails(data.text) };
    await saveProfile(profile);
    if (generation !== ingestGeneration) return profile;
    renderProfile();
    $("formError").hidden = true;
    return profile;
  })();
  pendingIngest = task;
  try {
    await task;
  } finally {
    if (pendingIngest === task) pendingIngest = null;
  }
  return profile;
}

function openProfileEditor() {
  if (!profile?.text) return;
  editSections = splitSections(profile.text, true);
  const wrap = $("profileSections");
  wrap.replaceChildren();
  editSections.forEach((section, index) => {
    const label = el("label", { class: "section-edit" });
    label.append(el("span", { class: "label", text: section.heading }));
    const area = el("textarea", {
      rows: String(Math.min(12, Math.max(3, Math.ceil(section.body.length / 60)))),
      "aria-label": `${section.heading} section`
    });
    area.value = section.body;
    area.dataset.index = String(index);
    label.append(area);
    wrap.append(label);
  });
  $("profileEdit").hidden = false;
  $("editProfile").hidden = true;
}

async function saveEditedProfile() {
  const areas = [...$("profileSections").querySelectorAll("textarea")];
  const merged = editSections.map((section, index) => ({
    ...section,
    body: areas[index]?.value ?? section.body
  }));
  profile = withResumeText(profile, joinSections(merged));
  await saveProfile(profile);
  renderProfile();
  $("profileEdit").hidden = true;
  $("editProfile").hidden = false;
}

function refreshProfile() {
  const generation = ingestGeneration;
  Promise.all([loadProfile(), loadIdentity().catch(() => ({}))])
    .then(([saved, identity]) => {
      manualIdentity = identity;
      if (generation === ingestGeneration && !pendingIngest) {
        profile = saved?.text ? { ...saved, details: resumeDetails(saved.text) } : null;
      }
      renderProfile();
    })
    .catch(() => {});
}

function initProfile() {
  refreshProfile();
  window.addEventListener("pageshow", event => { if (event.persisted) refreshProfile(); });
  $("editProfile").addEventListener("click", openProfileEditor);
  $("saveProfileBtn").addEventListener("click", () => {
    saveEditedProfile().catch(() => showError("Could not save the profile."));
  });
  $("cancelProfileBtn").addEventListener("click", () => {
    $("profileEdit").hidden = true;
    $("editProfile").hidden = false;
  });
  $("forgetProfile").addEventListener("click", async () => {
    ++ingestGeneration;
    try {
      await clearProfile();
      profile = null;
      $("resume").value = "";
      $("fileLabel").textContent = "No file chosen";
      $("dropzone").classList.remove("has-file");
      renderProfile();
    } catch {
      showError("Could not remove the saved profile from this browser.");
    }
  });
}

async function onSubmit(event) {
  event.preventDefault();
  const button = $("submitBtn");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await submitAnalysis();
  } finally {
    button.disabled = false;
  }
}

async function submitAnalysis() {
  $("formError").hidden = true;

  const resumeMode = activeMode("resume");
  const jobMode = activeMode("job");
  const jobUrl = jobMode === "url" ? $("jobUrl").value.trim() : "";
  const jobText = jobMode === "text" ? $("jobText").value.trim() : "";

  if (pendingIngest) {
    try {
      await pendingIngest;
    } catch (err) {
      return showError(err.message || "Could not read that file.");
    }
  }

  const pastedResume = resumeMode === "text" ? $("resumeText").value.trim() : "";
  if (resumeMode === "text" && pastedResume.length > 0 && pastedResume.length < 80) {
    return showError("That resume text is too short. Paste at least 80 characters, or clear the box to use your saved profile.");
  }
  let resumeToSend = "";
  if (pastedResume.length >= 80) {
    resumeToSend = pastedResume;
    if (!profile || profile.text !== pastedResume) {
      profile = { name: "pasted resume", text: pastedResume, savedAt: Date.now(), details: resumeDetails(pastedResume) };
      saveProfile(profile).catch(() => {});
      renderProfile();
    }
  } else if (profile?.text?.length >= 80) {
    resumeToSend = profile.text;
  }

  if (!resumeToSend) return showError("Attach a resume, or paste at least 80 characters of resume text.");
  if (!jobUrl && jobText.length < 200) return showError("Add a job link, or paste at least 200 characters of the posting.");

  const body = new FormData();
  body.append("resumeText", resumeToSend);
  if (jobUrl) body.append("jobUrl", jobUrl);
  if (jobText) body.append("jobText", jobText);

  const timer = startProgress();

  try {
    const res = await fetch("/api/analyze", { method: "POST", body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed with HTTP ${res.status}`);
    history.replaceState(null, "", `/?run=${data.id}`);
    render(data, { resume: resumeToSend, jobUrl, jobText });
  } catch (err) {
    showError(err.message || "Analysis failed.");
    $("idle").hidden = false;
  } finally {
    stopProgress(timer);
  }
}

async function loadRunFromQuery() {
  const id = new URLSearchParams(location.search).get("run");
  if (!id) return;
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(id)}`);
    if (!res.ok) return;
    render(await res.json());
  } catch {
    /* a broken share link falls back to the form */
  }
}

initWorkspace();
initTheme();
initHealth();
initSwitches();
initFile();
initProfile();
$("form").addEventListener("submit", onSubmit);
$("sampleBtn").addEventListener("click", loadSample);
loadCapturedJob();
loadRunFromQuery();
document.documentElement.dataset.ready = "1";
