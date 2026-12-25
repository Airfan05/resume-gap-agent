import { splitSections, joinSections } from "./sections.js";

const STATUS_LABEL = { met: "met", partial: "partial", missing: "missing" };
const EXPERIENCE_HEADS = ["experience", "work experience", "employment", "projects"];

function h(doc, tag, props = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child !== null && child !== undefined) node.append(child);
  }
  return node;
}

export function matchLibrary(skill, library) {
  const tokens = String(skill || "")
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((token) => token.length >= 3);
  if (!tokens.length) return null;
  let best = null;
  for (const entry of Array.isArray(library) ? library : []) {
    const text = String(entry?.text || "");
    const hay = ` ${text.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ")} `;
    const score = tokens.filter((token) => hay.includes(token)).length;
    if (score > 0 && (!best || score > best.score)) best = { id: entry.id, text, score };
  }
  return best;
}

// The original text is copied, never edited: splitSections returns new objects.
export function buildRevisedResume(resumeText, bullet) {
  const sections = splitSections(String(resumeText || ""));
  const line = `- ${String(bullet || "").replace(/\s+/g, " ").trim()}`;
  const target = sections.find((section) => EXPERIENCE_HEADS.includes(section.heading));
  if (target) {
    target.body = target.body ? `${target.body}\n${line}` : line;
  } else {
    sections.push({ heading: "selected evidence", body: line });
  }
  return joinSections(sections);
}

function downloadText(doc, filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = h(doc, "a", { href: url, download: filename });
  (doc.body || doc.documentElement).append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function httpApi(runId) {
  let device = localStorage.getItem("rga-private-coach");
  if (!device) {
    device = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem("rga-private-coach", device);
  }
  const headers = { "x-coach-workspace": device };
  const post = async (path, body) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ runId, ...body })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed with HTTP ${res.status}`);
    if (!data.session) throw new Error(data.error || "No coaching step is available for this analysis.");
    return data.session;
  };
  return {
    get: async () => {
      const res = await fetch(`/api/coach?run=${encodeURIComponent(runId || "")}`, { headers });
      if (!res.ok) return null;
      return (await res.json().catch(() => ({}))).session || null;
    },
    start: () => post("/api/coach/start", {}),
    answer: (input) => post("/api/coach/answer", input),
    approve: (input) => post("/api/coach/approve", input),
    next: () => post("/api/coach/next", {}),
    stop: () => post("/api/coach/stop", {})
  };
}

export function mountCoach(root, ctx = {}) {
  const doc = root?.ownerDocument;
  if (!doc || typeof doc.createElement !== "function") {
    throw new Error("mountCoach needs a mounted element with an ownerDocument.");
  }
  const analysis = ctx.analysis || {};
  const source = ctx.source || null;
  const library = Array.isArray(ctx.library) ? ctx.library : [];
  const api = ctx.api || httpApi(analysis.id);
  const saveEvidence = typeof ctx.saveEvidence === "function" ? ctx.saveEvidence : () => {};
  // ctx.updateAnalysis is deliberately unused: the loop never overwrites the stored report.

  const panel = h(doc, "section", { class: "coach", "aria-labelledby": "coach-title" });
  root.append(panel);

  let session = ctx.session || null;
  let busy = false;
  let error = "";
  let savedFor = "";
  let destroyed = false;
  let renderedStep = "";
  let currentTitle = null;

  function title(text) {
    currentTitle = h(doc, "h3", { id: "coach-title", text });
    return currentTitle;
  }

  function button(label, onClick, extra = {}) {
    return h(doc, "button", {
      type: "button",
      class: extra.primary ? "coach-primary" : "coach-ghost",
      text: busy ? "Working…" : label,
      disabled: busy ? "" : null,
      onclick: () => run(onClick)
    });
  }

  async function run(action) {
    if (busy || destroyed) return;
    busy = true;
    error = "";
    render();
    try {
      session = await action();
      if (session?.step === "done" && session.approved?.text && savedFor !== session.approved.at) {
        await saveEvidence(session.approved.text);
        await ctx.saveRevision?.(session);
        savedFor = session.approved.at;
      }
    } catch (err) {
      error = err?.message || "Something went wrong.";
    } finally {
      busy = false;
      render();
    }
  }

  function statusLine(req) {
    return h(doc, "p", { class: "coach-note", text: `Now: ${STATUS_LABEL[req] || req}` });
  }

  function libraryBlock(skill, area) {
    const match = matchLibrary(skill, library);
    if (!match) return null;
    return h(doc, "details", { class: "coach-example" }, [
      h(doc, "summary", { text: `Saved evidence mentioning ${skill}` }),
      h(doc, "p", { text: match.text }),
      h(doc, "button", { type: "button", text: "Use this example in my answer", onclick: () => {
        area.value = match.text;
        area.dispatchEvent(new Event("input"));
        area.focus();
      } })
    ]);
  }

  function answerForm(current, label) {
    const area = h(doc, "textarea", {
      rows: "3",
      "aria-label": "What you did, in your own words",
      placeholder: "The project, your part, the tools, the result or a number you can defend."
    });
    const key = "rga-answer:" + analysis.id + ":" + current.gap.skill;
    try { area.value = localStorage.getItem(key) || current.answer?.text || ""; } catch {}
    area.addEventListener("input", () => {
      try { localStorage.setItem(key, area.value); } catch {}
    });
    async function submitAnswer(branch) {
      const result = await api.answer(branch === "none" ? {branch} : {branch, text:area.value});
      try { localStorage.removeItem(key); } catch {}
      return result;
    }
    const noneButton = button("I have no real example", () => submitAnswer("none"));
    return h(doc, "div", { class: "coach-body" }, [
      h(doc, "div", { class: "scout-hello coach-scout" }, [
        h(doc, "img", { src: "/scout.webp", alt: "", width: "64", height: "64" }),
        h(doc, "div", {}, [h(doc, "strong", { text: "Scout" }), h(doc, "p", { text: current.question })])
      ]),
      libraryBlock(current.gap.skill, area),
      area,
      h(doc, "div", { class: "coach-actions" }, [
        button(label, () => submitAnswer("example"), { primary: true }),
        noneButton,
        button("Stop for now", () => api.stop())
      ])
    ]);
  }

  function renderIntro() {
    return [
      title("Guided revision"),
      h(doc, "p", {
        text: "Turn the highest-weight skill gap into one stronger bullet. Nothing is rewritten until you approve it and the checker can ground it."
      }),
      h(doc, "p", { class: "coach-note", text: "Your original résumé is never changed, and the server does not keep it." }),
      h(doc, "div", { class: "coach-actions" }, [
        button("Start guided revision", () => api.start(), { primary: true })
      ])
    ];
  }

  function renderQuestion(current) {
    return [
      title(`Close the gap: ${current.gap.skill}`),
      h(doc, "blockquote", { class: "coach-quote", text: current.gap.requirement }),
      answerForm(current, "Use my example")
    ];
  }

  function renderReview(current) {
    const draft = current.draft || {};
    const area = h(doc, "textarea", { rows: "3", "aria-label": "Proposed bullet, editable" });
    area.value = draft.bullet || "";
    return [
      title("Check this bullet"),
      h(doc, "div", { class: "coach-compare" }, [
        h(doc, "div", { class: "coach-before" }, [
          h(doc, "h4", { text: "Before" }),
          h(doc, "p", { text: current.gap.requirement }),
          statusLine(current.gap.status)
        ]),
        h(doc, "div", { class: "coach-after" }, [
          h(doc, "h4", { text: "After" }),
          h(doc, "p", { class: "coach-note", text: "Your words:" }),
          h(doc, "p", { text: current.answer?.text || "" }),
          area
        ])
      ]),
      draft.fallback ? h(doc, "p", { class: "coach-note", text: draft.note || "" }) : null,
      h(doc, "p", { class: "coach-note", text: "Approving saves this bullet to your evidence library and rechecks the requirement." }),
      h(doc, "div", { class: "coach-actions" }, [
        button("Approve and recheck", () => api.approve({ approved: true, text: area.value }), { primary: true }),
        button("Not accurate", () => api.approve({ approved: false })),
        button("Stop for now", () => api.stop())
      ])
    ];
  }

  function renderNone(current) {
    const gap = (analysis.gaps || []).find((item) => item.skill === current.gap.skill);
    const resources = (gap?.resources || []).slice(0, 2);
    return [
      title("No example yet — nothing invented"),
      h(doc, "p", {
        text: `The coach will not write ${current.gap.skill} experience you do not have. Practise it, then come back with what you built.`
      }),
      resources.length
        ? h(doc, "ul", {}, resources.map((resource) =>
            h(doc, "li", {}, [
              h(doc, "a", { href: resource.url, target: "_blank", rel: "noopener noreferrer", text: resource.title })
            ])
          ))
        : h(doc, "p", { class: "coach-note", text: "No verified course is listed for this skill yet." }),
      h(doc, "p", { class: "coach-note", text: "If you do have an example, describe it here." }),
      answerForm(current, "Use my example")
    ];
  }

  function revisedText(current) {
    const approved = [...(current.history || []), current].map(entry => entry.approved?.text).filter(Boolean);
    return approved.reduce((text, bullet) => buildRevisedResume(text, bullet), source.resume);
  }

  function renderDone(current) {
    const result = current.recheck || {};
    let outcome;
    if (result.certainty === "uncertain") {
      outcome = h(doc, "div", { class: "coach-uncertain", role: "status" }, [
        h(doc, "p", { class: "coach-result", text: "Uncertain" }),
        h(doc, "p", { text: result.note || "The checker could not ground this change." }),
        h(doc, "p", { class: "coach-note", text: `Score stays ${result.score?.before ?? "?"}/100.` })
      ]);
    } else if (result.changed) {
      outcome = h(doc, "div", { role: "status" }, [
        h(doc, "p", { class: "coach-result", text: `${current.gap.skill}: ${result.from} → ${result.to}` }),
        h(doc, "p", { text: `Score ${result.score?.before} → ${result.score?.after} of 100.` }),
        result.quote ? h(doc, "blockquote", { class: "coach-quote", text: result.quote }) : null,
        h(doc, "p", { class: "coach-note", text: result.note || "" })
      ]);
    } else {
      outcome = h(doc, "div", { role: "status" }, [
        h(doc, "p", { class: "coach-result", text: `${current.gap.skill}: no change` }),
        h(doc, "p", { text: result.note || "The approved evidence does not strengthen this requirement yet." }),
        h(doc, "p", { class: "coach-note", text: `Score stays ${result.score?.before ?? "?"}/100.` })
      ]);
    }
    const approved = current.approved?.text || "";
    return [
      title("Rechecked against your approved evidence"),
      outcome,
      h(doc, "div", { class: "coach-approved" }, [
        h(doc, "h4", { text: "Approved bullet" }),
        h(doc, "p", { text: approved })
      ]),
      current.approved?.edited
        ? h(doc, "p", { class: "coach-note", text: "You edited the draft; the recheck covers your wording." })
        : null,
      source?.resume
        ? h(doc, "div", { class: "coach-actions" }, [
            h(doc, "button", {
              type: "button",
              class: "coach-primary",
              text: "Download revised résumé",
              onclick: () => downloadText(doc, "revised-resume.txt", revisedText(current))
            })
          ])
        : h(doc, "p", { class: "coach-note", text: "The revised résumé download needs the original text from this browser." })
    ];
  }

  function renderPaused(current) {
    return [
      title(`Paused: ${current.gap.skill}`),
      h(doc, "p", { text: "This session is saved. Resume it here, or after a reload of this page." }),
      h(doc, "blockquote", { class: "coach-quote", text: current.gap.requirement }),
      h(doc, "div", { class: "coach-actions" }, [
        button("Resume", () => api.start(), { primary: true })
      ])
    ];
  }

  function render() {
    if (destroyed) return;
    const children = [];
    if (error) children.push(h(doc, "p", { class: "coach-error", role: "alert", text: error }));
    if (!session) children.push(...renderIntro());
    else if (session.paused && session.step !== "done") children.push(...renderPaused(session));
    else if (session.step === "question" || session.step === "rejected") children.push(...renderQuestion(session));
    else if (session.step === "review") children.push(...renderReview(session));
    else if (session.step === "none") children.push(...renderNone(session));
    else if (session.step === "done") children.push(...renderDone(session));
    else children.push(...renderIntro());
    if (session && !session.paused && ["done", "none"].includes(session.step)) {
      if (session.finished) children.push(h(doc, "p", { text: "All priority skill gaps have been reviewed." }));
      else children.push(button("Review next priority gap", () => api.next()));
      if (session.step === "none" && source?.resume && session.history?.some(entry => entry.approved)) {
        children.push(h(doc, "button", { type: "button", text: "Download revised résumé",
          onclick: () => downloadText(doc, "revised-resume.txt", revisedText(session)) }));
      }
    }
    children.push(h(doc, "div", { class: "coach-status", role: "status", text: busy ? "Checking…" : "" }));
    panel.replaceChildren(...children);
    const step = `${session?.step || "intro"}:${session?.paused ? "paused" : "live"}`;
    if (currentTitle && step !== renderedStep) {
      renderedStep = step;
      currentTitle.tabIndex = -1;
      currentTitle.focus();
    }
  }

  const ready = (async () => {
    if (ctx.session) {
      render();
      return;
    }
    render();
    try {
      const saved = await api.get();
      if (saved) session = saved;
    } catch {
      /* a failed restore leaves the start button in place */
    }
    render();
  })();

  return {
    ready,
    refresh: async () => {
      try {
        session = (await api.get()) || session;
      } catch {
        /* keep the session already on screen */
      }
      render();
    },
    destroy: () => {
      destroyed = true;
      panel.remove();
    }
  };
}
