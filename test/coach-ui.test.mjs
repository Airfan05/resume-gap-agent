import test from "node:test";
import assert from "node:assert/strict";
import { mountCoach, matchLibrary, buildRevisedResume } from "../public/coach.js";

const RUN = "r_0123456789abcdef";
const GAP = { id: "r1", skill: "Kubernetes", requirement: "Kubernetes in production", importance: 4, status: "missing", kind: "skill" };
const ANALYSIS = {
  id: RUN,
  job: { title: "Platform Engineer" },
  gaps: [
    {
      skill: "Kubernetes",
      importance: 4,
      status: "missing",
      kind: "skill",
      requirement: "Kubernetes in production",
      resources: [{ title: "Kubernetes Fundamentals", url: "https://coursera.org/learn/kubernetes" }]
    }
  ]
};
const RESUME = `AHMAD IRFAN

SUMMARY
Backend engineer. ahmad@example.com

EXPERIENCE
Senior Engineer, PayFlow
- Led migration of 40 services from PHP to Node.js

SKILLS
Node.js, SQL`;

const LIBRARY = [{ id: "k8s", text: "Kubernetes: moved 12 services to a managed cluster and cut deploys from 20 minutes to 4." }];
const ANSWER = "I migrated 12 services to a managed Kubernetes cluster and cut deploy time by 30%.";
const BULLET = "Migrated 12 services to managed Kubernetes, cutting deploy time 30%";

const QUESTION = {
  version: 1,
  runId: RUN,
  step: "question",
  paused: false,
  gap: GAP,
  question: "What did you run in Kubernetes, and at what scale?",
  answer: null,
  draft: null,
  approved: null,
  recheck: null
};
const REVIEW = {
  ...QUESTION,
  step: "review",
  answer: { branch: "example", text: ANSWER, at: "2026-12-05T00:00:01.000Z" },
  draft: { bullet: BULLET, quote: "migrated 12 services to a managed Kubernetes cluster", grounded: true, fallback: false, note: "" }
};
const DONE = {
  ...REVIEW,
  step: "done",
  approved: { text: BULLET, edited: false, at: "2026-12-05T00:00:02.000Z" },
  recheck: {
    certainty: "exact",
    from: "missing",
    to: "met",
    changed: true,
    quote: "Migrated 12 services to managed Kubernetes",
    note: "Direct project evidence.",
    score: { before: 34, after: 55 }
  }
};
const NONE = { ...QUESTION, step: "none", answer: { branch: "none", text: "", at: "2026-12-05T00:00:01.000Z" }, draft: null };
const PAUSED = { ...QUESTION, paused: true };

function makeDocument() {
  const doc = {};
  function node(tag) {
    const el = {
      tagName: String(tag).toLowerCase(),
      ownerDocument: doc,
      children: [],
      attrs: {},
      listeners: {},
      className: "",
      textContent: "",
      value: "",
      hidden: false,
      disabled: false,
      tabIndex: 0,
      append(...kids) {
        for (const kid of kids) {
          if (kid === null || kid === undefined) continue;
          kid.parent = el;
          el.children.push(kid);
        }
      },
      replaceChildren(...kids) {
        el.children = [];
        el.append(...kids);
      },
      setAttribute(name, value) {
        el.attrs[name] = String(value);
        if (name === "disabled") el.disabled = true;
      },
      getAttribute(name) {
        return el.attrs[name] ?? null;
      },
      addEventListener(type, fn) {
        (el.listeners[type] ||= []).push(fn);
      },
      remove() {
        if (el.parent) el.parent.children = el.parent.children.filter((kid) => kid !== el);
      },
      focus() {
        doc.focused = el;
      },
      click() {
        for (const fn of el.listeners.click || []) fn({ currentTarget: el, preventDefault() {} });
      }
    };
    return el;
  }
  doc.createElement = (tag) => node(tag);
  doc.documentElement = node("html");
  doc.body = node("body");
  return doc;
}

function all(node, out = []) {
  out.push(node);
  for (const kid of node.children || []) all(kid, out);
  return out;
}

function textOf(node) {
  return [node.textContent || "", ...(node.children || []).map(textOf)].join(" ");
}

function button(root, label) {
  return all(root).find((node) => node.tagName === "button" && textOf(node).includes(label));
}

function area(root) {
  return all(root).find((node) => node.tagName === "textarea");
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function fakeApi(initial = null) {
  const calls = [];
  const state = { session: initial };
  return {
    calls,
    state,
    get: async () => {
      calls.push("get");
      return state.session;
    },
    start: async () => {
      calls.push("start");
      state.session = state.session ? { ...state.session, paused: false } : QUESTION;
      return state.session;
    },
    answer: async (input) => {
      calls.push(["answer", input]);
      state.session = input.branch === "none" ? NONE : REVIEW;
      return state.session;
    },
    approve: async (input) => {
      calls.push(["approve", input]);
      state.session = input.approved ? DONE : { ...REVIEW, step: "rejected" };
      return state.session;
    },
    stop: async () => {
      calls.push("stop");
      state.session = PAUSED;
      return state.session;
    }
  };
}

async function mount(session = null, api = fakeApi(session)) {
  const doc = makeDocument();
  const root = doc.createElement("div");
  const saved = [];
  const view = mountCoach(root, {
    analysis: ANALYSIS,
    source: { resume: RESUME, jobText: "job text", jobUrl: "" },
    library: LIBRARY,
    saveEvidence: (text) => saved.push(text),
    api,
    session
  });
  await view.ready;
  return { doc, root, api, saved, view };
}

test("the library example is chosen by skill, and short tokens are ignored", () => {
  assert.match(matchLibrary("Kubernetes", LIBRARY).text, /Kubernetes/);
  assert.equal(matchLibrary("Terraform", LIBRARY), null);
  assert.equal(matchLibrary("go", LIBRARY), null);
});

test("a revised resume inserts the bullet and leaves the original untouched", () => {
  const revised = buildRevisedResume(RESUME, BULLET);
  assert.ok(revised.includes(`- ${BULLET}`));
  const experience = revised.indexOf("EXPERIENCE");
  const skills = revised.indexOf("SKILLS");
  assert.ok(revised.indexOf(BULLET) > experience && revised.indexOf(BULLET) < skills);
  for (const line of RESUME.split("\n").filter((line) => line.trim())) {
    assert.ok(revised.includes(line), `missing line: ${line}`);
  }
  assert.equal(RESUME.includes(BULLET), false);

  const noExperience = buildRevisedResume("Just a paragraph.", BULLET);
  assert.match(noExperience, /SELECTED EVIDENCE/);
  assert.match(noExperience, new RegExp(BULLET.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("start, answer and approve walk from question to an exact recheck", async () => {
  const { root, api, saved } = await mount();
  assert.ok(textOf(root).includes("Guided revision"));

  button(root, "Start guided revision").click();
  await flush();
  assert.deepEqual(api.calls[0], "get");
  assert.ok(textOf(root).includes("What did you run in Kubernetes"));
  assert.ok(textOf(root).includes("Kubernetes: moved 12 services"));

  area(root).value = ANSWER;
  button(root, "Use my example").click();
  await flush();
  const answerCall = api.calls.find((call) => Array.isArray(call) && call[0] === "answer");
  assert.deepEqual(answerCall[1], { branch: "example", text: ANSWER });

  assert.ok(textOf(root).includes("Before"));
  assert.ok(textOf(root).includes("After"));
  assert.equal(area(root).value, BULLET);

  button(root, "Approve and recheck").click();
  await flush();
  const approveCall = api.calls.find((call) => Array.isArray(call) && call[0] === "approve");
  assert.deepEqual(approveCall[1], { approved: true, text: BULLET });
  assert.ok(textOf(root).includes("Kubernetes: missing → met"));
  assert.ok(textOf(root).includes("Score 34 → 55"));
  assert.deepEqual(saved, [BULLET]);
});

test("a reloaded page restores a finished session without starting a new one", async () => {
  const { root, api } = await mount(null, fakeApi(DONE));
  assert.ok(api.calls.includes("get"));
  assert.equal(api.calls.includes("start"), false);
  assert.ok(textOf(root).includes("Rechecked against your approved evidence"));
  assert.ok(textOf(root).includes("Kubernetes: missing → met"));
  assert.equal(button(root, "Approve and recheck"), undefined);
});

test("a paused session resumes from where it stopped", async () => {
  const { root, api } = await mount(PAUSED);
  assert.ok(textOf(root).includes("Paused: Kubernetes"));
  button(root, "Resume").click();
  await flush();
  assert.ok(api.calls.includes("start"));
  assert.ok(textOf(root).includes("What did you run in Kubernetes"));
});

test("the no-example branch offers practice and no approval", async () => {
  const { root } = await mount();
  button(root, "Start guided revision").click();
  await flush();
  button(root, "I have no real example").click();
  await flush();
  assert.ok(textOf(root).includes("nothing invented"));
  assert.ok(textOf(root).includes("Kubernetes Fundamentals"));
  assert.equal(button(root, "Approve and recheck"), undefined);
});

test("a rejected draft asks for the example again", async () => {
  const { root } = await mount(REVIEW);
  button(root, "Not accurate").click();
  await flush();
  assert.ok(textOf(root).includes("What did you run in Kubernetes"));
  assert.ok(area(root));
  assert.equal(button(root, "Approve and recheck"), undefined);
});

test("the revised resume download is built from the original and the approved bullet", async () => {
  const { doc, root } = await mount(DONE);
  const created = [];
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    created.push(blob);
    return "blob:coach";
  };
  URL.revokeObjectURL = () => {};
  try {
    button(root, "Download revised résumé").click();
  } finally {
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
  assert.equal(created.length, 1);
  const text = await created[0].text();
  assert.ok(text.includes(`- ${BULLET}`));
  assert.ok(text.includes("ahmad@example.com"));
  assert.equal(doc.body.children.length, 0);
});
