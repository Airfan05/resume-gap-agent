import { me } from "/session.js";

const destinations = {
  home: "Analysis", coach: "Revision coach", library: "Evidence library",
  conditions: "Must-haves", changes: "Revision comparison", compare: "Shortlist", interview: "Talk to Scout"
};

let current = null;
let activeSource = null;
let activeCleanup = null;
let viewGeneration = 0;
let dbPromise = null;
let dbKey = "";
async function database() {
  const username = await me();
  const name = `rga-workspace:${username || "guest"}`;
  if (dbPromise && dbKey === name) return dbPromise;
  dbKey = name;
  dbPromise = new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("runs", { keyPath: "id" });
      open.result.createObjectStore("examples", { keyPath: "id" });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => { dbPromise = null; reject(open.error); };
  });
  return dbPromise;
}
async function record(store, mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = operation(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || request.error);
  });
}
function pageId() {
  const id = new URLSearchParams(location.search).get("page");
  return Object.hasOwn(destinations, id) ? id : "home";
}
function syncIsland() {
  const nav = document.getElementById("workspace-nav");
  const report = document.getElementById("report");
  const home = pageId() === "home";
  nav.hidden = home && (!report || report.hidden);
}

const ICONS = {
  home: "M4 20V10m5 10V4m5 16v-7m5 7V8",
  coach: "M4 5h16v11H9l-5 4z",
  library: "M5 4h4v16H5zM11 4h4v16h-4zM17 5l3 15",
  conditions: "M5 6h14M5 12h14M5 18h9",
  changes: "M4 9h13l-3-3m6 9H7l3 3",
  compare: "M4 6h7v12H4zM13 6h7v12h-7z",
  interview: "M12 4a3 3 0 0 1 3 3v4a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3"
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.7");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}
export function navigateWorkspace(id) {
  const url = new URL(location.href);
  if (id === "home") url.searchParams.delete("page");
  else url.searchParams.set("page", id);
  url.hash = "";
  if (url.href !== location.href) history.pushState(null, "", url);
  showPage(true);
}
export async function acceptReport(analysis, source) {
  current = analysis;
  activeSource = source;
  try {
    const old = await record("runs", "readonly", s => s.get(analysis.id));
    const savedSource = source || old?.source || null;
    await record("runs", "readwrite", s => s.put({id:analysis.id, analysis, source:savedSource}));
    if (current?.id === analysis.id) activeSource = savedSource;
  } catch { /* The current report is available when device storage is full. */ }
  await showPage(false);
}
export function resetWorkspace() {
  current = null;
  activeSource = null;
  showPage(false);
}
async function showPage(focus) {
  const generation = ++viewGeneration;
  const id = pageId();
  const root = document.getElementById("workspace-page");
  if (activeCleanup) {
    try { activeCleanup(); } catch { /* the page is being replaced anyway */ }
    activeCleanup = null;
  }
  const home = id === "home";
  document.querySelector("main.layout").hidden = !home;
  root.hidden = home;
  syncIsland();
  document.getElementById("island-label").textContent = destinations[id];
  document.getElementById("workspace-nav").classList.remove("is-busy");
  for (const link of document.querySelectorAll("#island-links a")) {
    if (link.dataset.page === id) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  root.replaceChildren();
  if (home) {
    if (focus) document.querySelector('#island-links [data-page="home"]').focus();
    return;
  }
  const heading = document.createElement("h1");
  heading.textContent = destinations[id];
  heading.tabIndex = -1;
  const content = document.createElement("section");
  root.append(heading, content);
  if (focus) { heading.focus(); window.scrollTo(0,0); }
  try {
    const [runs, library] = await Promise.all([
      record("runs","readonly",s=>s.getAll()), record("examples","readonly",s=>s.getAll())
    ]);
    if (generation !== viewGeneration) return;
    runs.sort((a,b)=>String(b.analysis.createdAt).localeCompare(String(a.analysis.createdAt)));
    const wanted = new URLSearchParams(location.search).get("run");
    const selected = wanted ? runs.find(r=>r.id===wanted) : runs.find(r=>!r.analysis.revisionOf);
    const useCurrent = current && (!wanted || current.id===wanted);
    const ctx = {
      username: await me(),
      analysis: useCurrent ? current : selected?.analysis || null,
      source: useCurrent ? activeSource : selected?.source || null,
      history:runs.filter(r=>id==="changes" || !r.analysis.revisionOf).map(r=>r.analysis), library,
      async saveRevision(session) {
        const base = this.analysis;
        const edits = [...(session.history || []), session].filter(turn=>turn.approved && turn.recheck);
        const last = edits.at(-1);
        if (!last) return;
        const revision = structuredClone(base);
        revision.id = base.id + "-" + last.approved.at;
        revision.revisionOf = base.id;
        revision.createdAt = last.approved.at;
        for (const turn of edits) {
          if (!turn.recheck.changed) continue;
          const req = revision.requirements.find(item=>item.skill===turn.gap.skill);
          if (req) Object.assign(req,{status:turn.recheck.to, evidence:turn.recheck.quote});
        }
        for (const status of ["met","partial","missing"]) {
          revision.fit[status] = revision.requirements.filter(req=>req.status===status).length;
        }
        revision.fit.score = last.recheck.score.after;
        await record("runs","readwrite",s=>s.put({id:revision.id, analysis:revision}));
      },
      async saveEvidence(value) {
        const text = String(value || "").trim();
        if (!text) return;
        const existing = library.find(item=>item.text===text);
        if (existing) return existing;
        const item = {id:crypto.randomUUID(),text};
        await record("examples","readwrite",s=>s.put(item));
        library.push(item);
        return item;
      },
      async removeEvidence(key) {
        await record("examples","readwrite",s=>s.delete(key));
        const index=library.findIndex(item=>item.id===key);
        if(index>=0) library.splice(index,1);
      }
    };
    if (["coach", "conditions", "interview"].includes(id) && runs.filter(r=>!r.analysis.revisionOf).length > 1) {
      const picker = document.createElement("label");
      picker.className = "role-picker";
      picker.append("Job posting");
      const select = document.createElement("select");
      for (const run of runs.filter(r=>!r.analysis.revisionOf)) {
        const option = document.createElement("option");
        option.value = run.id;
        const date = run.analysis.createdAt ? new Date(run.analysis.createdAt).toLocaleDateString() : "";
        option.textContent = [run.analysis.job.title, run.analysis.job.company, date].filter(Boolean).join(" · ");
        option.selected = run.id === ctx.analysis?.id;
        select.append(option);
      }
      select.addEventListener("change", () => {
        const url = new URL(location.href);
        url.searchParams.set("run", select.value);
        location.assign(url);
      });
      picker.append(select);
      root.insertBefore(picker, content);
    }
    if (id==="coach" && !ctx.analysis) {
      content.textContent = "Analyse a résumé and a posting to start a revision session.";
      return;
    }
    if (id==="coach") await (await import("./coach.js")).mountCoach(content,ctx);
    else {
      const career = await import("./career.js");
      if (generation !== viewGeneration) return;
      activeCleanup = career.mountCareer(content,id,ctx) || null;
    }
  } catch(error) {
    content.textContent = "Could not open this workspace. " + error.message;
  }
}
export function initWorkspace() {
  for (const link of document.querySelectorAll('main.layout a[href="?page=interview"]')) {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateWorkspace("interview");
    });
  }
  const nav = document.getElementById("workspace-nav");
  const links = document.getElementById("island-links");
  for (const [id,label] of Object.entries(destinations)) {
    const link = document.createElement("a");
    link.dataset.page = id;
    link.href = id === "home" ? location.pathname : `?page=${id}`;
    link.title = label;
    link.setAttribute("aria-label", label);
    link.append(icon(id));
    link.addEventListener("click",event=>{
      if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateWorkspace(id);
    });
    links.append(link);
  }
  window.addEventListener("popstate",()=>showPage(true));
  window.addEventListener("rga:status", (event) => {
    if (pageId() !== "home") return;
    const detail = event.detail || {};
    const label = document.getElementById("island-label");
    if (typeof detail.text === "string" && detail.text) label.textContent = detail.text;
    nav.classList.toggle("is-busy", Boolean(detail.busy));
  });
  showPage(false);
}
