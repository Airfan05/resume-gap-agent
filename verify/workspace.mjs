import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { QUESTION_PROMPT, DRAFT_PROMPT } from "../src/coach.mjs";
import { SCOUT_PROMPT } from "../src/scout.mjs";
import { newRunId, saveRun } from "../src/store.mjs";
import { launch } from "./cdp.mjs";

const original = {
  owner: "admin",
  id: newRunId(), createdAt: new Date().toISOString(), job: {title:"Platform engineer",company:"Example",source:"text"},
  fit:{score:50,met:1,partial:0,missing:1}, requirements:[
    {id:"r1",text:"Build SQL reports",skill:"SQL",kind:"skill",importance:5,status:"met",evidence:"I built SQL reports for inventory."},
    {id:"r2",text:"Manage infrastructure with Terraform",skill:"Terraform",kind:"skill",importance:5,status:"missing",evidence:""}
  ], gaps:[{skill:"Terraform",kind:"skill",status:"missing",importance:5,requirement:"Manage infrastructure with Terraform",resources:[]}],
  strengths:[{skill:"SQL",evidence:"I built SQL reports for inventory."}], summary:"SQL is evidenced.",
  plan:[{week:1,focus:"Terraform",actions:["Build a project."]}]
};
const second = structuredClone(original);
second.id = newRunId();
second.job.title = "Infrastructure engineer";
const coachDir = await fs.mkdtemp(path.join(os.tmpdir(),"rga-workspace-test-"));
process.env.RGA_USERS_FILE = path.join(coachDir,"test-users.json");
process.env.RGA_PASSWORD = "workspace-test-password";
const { createServer } = await import("../server.mjs");
const example = "Maintained Terraform modules for the inventory service.";
const scout = { openings: 0, sends: 0, failOpenings: 1, failSends: 0, lastConversation: [] };
const server = createServer({coachDir, chat: async ({system, user}) => {
  if(system === SCOUT_PROMPT) {
    const { conversation, report, opening } = JSON.parse(user);
    assert.equal(report.role, original.job.title);
    if (opening) {
      assert.deepEqual(conversation, []);
      scout.openings += 1;
      if (scout.failOpenings > 0) {
        scout.failOpenings -= 1;
        throw new Error("Scout is warming up.");
      }
      return {data:{reply:"Hi, I’m Scout. What did the inventory report show?"}};
    }
    assert.equal(conversation.at(-1).role, "user");
    assert.ok(conversation[0].role === "assistant" || conversation[0].role === "user");
    scout.sends += 1;
    scout.lastConversation = conversation;
    if (scout.failSends > 0) {
      scout.failSends -= 1;
      throw new Error("Scout is offline.");
    }
    if (conversation.at(-1).text === "It showed a backlog on Mondays.") {
      return {data:{reply:"Who acted on the Monday backlog?"}};
    }
    return {data:{reply:"Tell me more about that."}};
  }
  if(system===QUESTION_PROMPT) return {data:{question:"Which Terraform modules did you maintain?"}};
  if(system===DRAFT_PROMPT) return {data:{bullet:example,quote:example}};
  return {data:{status:"met",quote:example,note:"Direct evidence."}};
}});
let browser;
try {
  await Promise.all([saveRun(original),saveRun(second)]);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:"+server.address().port;
  const login = await fetch(base + "/login", {
    method:"POST", body:new URLSearchParams({username:"admin",password:process.env.RGA_PASSWORD}), redirect:"manual"
  });
  assert.equal(login.status,303);
  const cookie = login.headers.get("set-cookie").split(";")[0].split("=")[1];
  browser=await launch({ width:390,height:844,mobile:true });
  await browser.send("Network.setCookie",{url:base,name:"rga_session",value:cookie,httpOnly:true});
  for (const run of [second,original]) {
    await browser.goto(base+"/?run="+run.id);
    for (let i=0;i<60 && await browser.evaluate("document.getElementById('report').hidden");i++) await new Promise(r=>setTimeout(r,100));
    assert.equal(await browser.evaluate("document.getElementById('report').hidden"),false);
  }
  const pages=["library","compare","conditions","changes","coach"];
  for (const page of pages) {
    await browser.evaluate(`document.querySelector('[data-page="${page}"]').click()`);
    let value="";
    for(let i=0;i<80;i++){
      value=await browser.evaluate("document.querySelector('#workspace-page > section')?.innerText || ''");
      if(value.trim()) break;
      await new Promise(r=>setTimeout(r,100));
    }
    assert.ok(value.trim() && !value.includes("Could not open this workspace"),page+" failed: "+value);
    assert.ok(await browser.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth+1"),page+" overflow");
    console.log("PASS",page, value.trim().slice(0,100).replaceAll("\n"," "));
  }
  const click = async label => {
    const code = `[...document.querySelectorAll(".coach button")].find(b=>b.textContent===${JSON.stringify(label)} && !b.disabled)`;
    for(let i=0;i<50 && !await browser.evaluate("Boolean("+code+")");i++) await new Promise(r=>setTimeout(r,100));
    await browser.evaluate(code+".click()");
  };
  await click("Start guided revision");
  for(let i=0;i<50 && !await browser.evaluate("Boolean(document.querySelector('.coach textarea'))");i++) await new Promise(r=>setTimeout(r,100));
  await browser.evaluate("document.querySelector('.coach textarea').value="+JSON.stringify(example));
  await click("Use my example");
  await click("Approve and recheck");
  await click("Review next priority gap");
  for(let i=0;i<50 && !await browser.evaluate("document.querySelector('.coach').innerText.includes('All priority')");i++) await new Promise(r=>setTimeout(r,100));
  assert.ok(await browser.evaluate("document.querySelector('.coach').innerText.includes('All priority')"));
  await browser.evaluate("document.querySelector('[data-page=changes]').click()");
  for(let i=0;i<50 && !await browser.evaluate("document.getElementById('workspace-page').innerText.includes('Terraform')");i++) await new Promise(r=>setTimeout(r,100));
  assert.ok(await browser.evaluate("document.getElementById('workspace-page').innerText.includes("+JSON.stringify(example)+")"));
  console.log("PASS coach approval appears in revision comparison");
  await browser.evaluate("history.back()");
  await new Promise(r=>setTimeout(r,200));
  assert.equal(await browser.evaluate("new URLSearchParams(location.search).get('page')"),"coach");
  assert.equal(await browser.evaluate("document.querySelector('#workspace-page h1').textContent"),"Revision coach");
  console.log("PASS browser Back returns to the previous workspace page");

  // Scout: a browser-shaped voice stack, so the real module can be driven here.
  await browser.evaluate(`
    window.__voice = { spoken: [], started: 0, aborted: 0, cancelled: 0, line: null, rec: null,
      fetch: [], neural: "fail", ctx: null, source: null };
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true,
      value: function (text) { this.text = String(text); } });
    Object.defineProperty(window, "SpeechRecognition", { configurable: true,
      value: function () {
        const rec = this;
        window.__voice.rec = rec;
        this.lang = "";
        this.start = () => { window.__voice.started += 1; };
        this.abort = () => { window.__voice.aborted += 1; };
      } });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
      speak(line) { window.__voice.spoken.push(line.text); window.__voice.line = line; },
      cancel() { window.__voice.cancelled += 1; window.__voice.line = null; }
    } });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: function () {
      const ctx = this;
      window.__voice.ctx = ctx;
      ctx.state = "suspended";
      ctx.destination = {};
      ctx.resumed = 0; ctx.closed = 0; ctx.decodes = 0; ctx.sources = [];
      ctx.resume = () => { ctx.resumed += 1; ctx.state = "running"; return Promise.resolve(); };
      ctx.close = () => { ctx.closed += 1; ctx.state = "closed"; return Promise.resolve(); };
      ctx.decodeAudioData = () => { ctx.decodes += 1; return Promise.resolve({ duration: 1 }); };
      ctx.createBufferSource = () => {
        const src = { started: 0, stopped: 0, onended: null, buffer: null,
          connect() {}, disconnect() {},
          start() { src.started += 1; },
          stop() { src.stopped += 1; } };
        ctx.sources.push(src);
        window.__voice.source = src;
        return src;
      };
    } });
    window.__wav = () => new Uint8Array([82,73,70,70,0,0,0,0,87,65,86,69]).buffer;
    window.__realFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
      const url = typeof input === "string" ? input : String(input && input.url);
      if (!url.includes("/api/scout/speech")) return window.__realFetch(input, init);
      const entry = { url, method: init.method, body: init.body, credentials: init.credentials, signal: init.signal, aborted: false };
      window.__voice.fetch.push(entry);
      if (init.signal) init.signal.addEventListener("abort", () => { entry.aborted = true; });
      if (window.__voice.neural === "ok") return Promise.resolve(new Response(window.__wav(), { status: 200 }));
      if (window.__voice.neural === "pending") return new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
      return Promise.resolve(new Response("unavailable", { status: 503 }));
    };
    // Start with an unavailable provider to exercise device speech fallback.
    Object.defineProperty(navigator, "language", { configurable: true, value: "es-ES" });
    true;
  `);
  const waitFor = async (expression, label) => {
    for(let i=0;i<80 && !await browser.evaluate(expression);i++) await new Promise(r=>setTimeout(r,100));
    assert.ok(await browser.evaluate(expression), label || expression);
  };
  const clickScout = label => browser.evaluate(
    `[...document.querySelectorAll('.scout-audio button')].find(b=>b.textContent===${JSON.stringify(label)} && !b.hidden).click()`
  );
  const settleSpeech = () => browser.evaluate("window.__voice.line.onend()");
  const say = text => browser.evaluate(
    `window.__voice.rec.onresult({resultIndex:0,results:[{0:{transcript:${JSON.stringify(text)}},isFinal:true}]})`
  );
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("Boolean(document.querySelector('.scout-stage'))", "Scout stage did not mount");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage h2').textContent"), "Scout");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage .scout-portrait img').getAttribute('src')"), "/scout-body.webp");
  assert.ok(await browser.evaluate("Boolean(document.querySelector('.scout-stage .scout-wing'))"));
  assert.ok(await browser.evaluate("document.querySelector('.scout-presence').textContent.trim().length > 0"));
  assert.ok(await browser.evaluate("document.querySelector('.scout-stage').hasAttribute('data-state')"));
  await waitFor("!document.querySelector('.scout-retry').hidden", "a failed opening offered no retry");
  assert.equal(await browser.evaluate("document.querySelectorAll('.scout-bubble').length"), 0);
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "error");
  assert.equal(await browser.evaluate("document.querySelector('.scout-compose button[type=submit]').disabled"), false);
  assert.equal(scout.openings, 1, "the opening was not sent immediately");
  await browser.evaluate("document.querySelector('.scout-retry').click()");
  await waitFor("document.querySelectorAll('.scout-bubble').length === 1", "the opening retry never produced a greeting");
  assert.equal(scout.openings, 2);
  const greeting = await browser.evaluate("document.querySelector('.scout-bubble p').textContent");
  assert.match(greeting, /inventory report/);
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "ready");
  const threadKey = "rga:career:v1:scout:admin." + original.id;
  const storedThread = () => browser.evaluate("JSON.parse(sessionStorage.getItem("+JSON.stringify(threadKey)+") || 'null')");
  let thread = await storedThread();
  assert.equal(thread.turns[0].role, "assistant");
  assert.equal(thread.turns[0].text, greeting);
  console.log("PASS Scout opens the conversation itself, retries once, and keeps the greeting as assistant-first history");

  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,200));
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("document.querySelectorAll('.scout-bubble').length === 1", "the greeting did not survive a remount");
  assert.equal(scout.openings, 2, "remounting sent a duplicate opening");
  await browser.evaluate("(()=>{const a=document.getElementById('scout-message'); a.value='A draft I typed myself.'; a.dispatchEvent(new Event('input',{bubbles:true}))})()");
  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,200));
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("Boolean(document.getElementById('scout-message'))");
  assert.equal(await browser.evaluate("document.getElementById('scout-message').value"), "A draft I typed myself.");
  assert.equal(await browser.evaluate("document.querySelectorAll('.scout-bubble').length"), 1);
  console.log("PASS remount keeps the thread and the typed draft without another opening");

  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  await clickScout("Start voice");
  assert.deepEqual(await browser.evaluate("window.__voice.spoken"), [greeting]);
  assert.equal(await browser.evaluate("window.__voice.fetch.length"), 1, "the multilingual voice was never requested");
  await settleSpeech();
  await say("I typed this by voice.");
  await waitFor("document.querySelector('.scout-status').textContent.includes('typed draft')", "voice overwrote the typed draft");
  assert.equal(await browser.evaluate("document.getElementById('scout-message').value"), "A draft I typed myself.");
  assert.equal(scout.sends, 0);
  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  console.log("PASS voice starts from a tap with the current Scout line and never clobbers a typed draft");

  await browser.evaluate("(()=>{const a=document.getElementById('scout-message'); a.value=''; a.dispatchEvent(new Event('input',{bubbles:true}))})()");
  await clickScout("Start voice");
  await settleSpeech();
  await say("It showed a backlog on Mondays.");
  await browser.evaluate("document.querySelector('.scout-transcript summary').click()");
  await waitFor("document.querySelector('.scout-log').innerText.includes('Who acted on the Monday backlog?')", "a voice transcript was not auto-submitted");
  assert.equal(scout.sends, 1);
  assert.equal(await browser.evaluate("window.__voice.spoken.at(-1)"), "Who acted on the Monday backlog?");
  assert.equal(scout.lastConversation.at(-1).role, "user");
  assert.equal(scout.lastConversation.length, 2);
  thread = await storedThread();
  assert.deepEqual(thread.turns.map(t=>t.role), ["assistant","user","assistant"]);
  assert.equal(thread.draft, "");
  await browser.evaluate("Array.from(document.querySelectorAll('.scout-bubble.mine button')).at(-1).click()");
  await waitFor("document.querySelector('.scout-log').innerText.includes('Saved to evidence')", "the spoken answer could not be saved as evidence");
  console.log("PASS spoken answers submit through the form, are spoken back, and save as evidence");
  await browser.screenshot("shots/workspace-390.png");

  scout.failSends = 1;
  // The reply was spoken and the session is still active, waiting to listen again.
  await settleSpeech();
  const cancelled = await browser.evaluate("window.__voice.cancelled");
  await say("Did that backlog have an owner?");
  await waitFor("document.querySelector('.scout-status').textContent.includes('Scout')", "a backend failure gave no message");
  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)", "voice stayed active after a backend failure");
  assert.ok(await browser.evaluate("window.__voice.cancelled > "+cancelled));
  assert.equal(await browser.evaluate("window.__voice.line"), null);
  console.log("PASS a backend failure stops voice");

  await clickScout("Start voice");
  const spoken = await browser.evaluate("window.__voice.spoken.length");
  const muted = await browser.evaluate("window.__voice.cancelled");
  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,250));
  assert.ok(await browser.evaluate("window.__voice.cancelled > "+muted), "leaving the page did not stop speech");
  assert.equal(await browser.evaluate("window.__voice.line"), null);
  await new Promise(r=>setTimeout(r,300));
  assert.equal(await browser.evaluate("window.__voice.spoken.length"), spoken);
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("Boolean(document.querySelector('.scout-stage'))");
  assert.equal(scout.openings, 2, "coming back reopened the conversation");
  assert.equal(await browser.evaluate("document.querySelectorAll('.scout-bubble').length"), 3);
  console.log("PASS navigation destroys the voice session and keeps the saved thread");

  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,200));
  await browser.evaluate(`(()=>{const s=JSON.parse(sessionStorage.getItem(${JSON.stringify(threadKey)})); s.turns=[{role:"user",text:"Earlier question"},{role:"assistant",text:"Earlier answer"},{role:"user",text:"A reply that never arrived"}]; sessionStorage.setItem(${JSON.stringify(threadKey)},JSON.stringify(s));})()`);
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("document.querySelectorAll('.scout-bubble').length === 3", "the legacy thread did not load");
  await browser.evaluate("document.querySelector('.scout-transcript summary').click()");
  await browser.evaluate("document.querySelector('.scout-typing summary').click()");
  await browser.evaluate("(()=>{const a=document.getElementById('scout-message'); a.value='Does that still count?'; requestAnimationFrame(()=>document.querySelector('.scout-compose').requestSubmit())})()");
  await waitFor("document.querySelector('.scout-log').innerText.includes('Tell me more about that.')", "a legacy thread ending on a user turn could not continue");
  assert.deepEqual(scout.lastConversation.map(t=>t.role), ["user","assistant","user"]);
  assert.equal(await browser.evaluate("document.querySelectorAll('.scout-bubble').length"), 5);
  console.log("PASS a legacy thread ending on a user turn still sends an alternating history");

  await clickScout("Start voice");
  await settleSpeech();
  await browser.evaluate(`window.__voice.rec.onerror({error:"not-allowed"})`);
  await waitFor("document.querySelector('.scout-status').textContent.includes('Microphone access is blocked')", "a blocked microphone gave no message");
  assert.equal(await browser.evaluate("document.querySelector('.scout-audio button:not([hidden])').textContent"), "Start voice");
  assert.equal(await browser.evaluate("window.__voice.line"), null);
  assert.equal(await browser.evaluate("document.querySelector('.scout-typing').open"), true);
  console.log("PASS a blocked microphone stops voice and leaves the text fallback open");

  const cancelledBefore = await browser.evaluate("window.__voice.cancelled");
  const turnsBefore = (await storedThread()).turns.length;
  await clickScout("Start voice");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "speaking");
  const spokenBefore = await browser.evaluate("window.__voice.spoken.length");
  await browser.evaluate("(()=>{const a=document.getElementById('scout-message'); a.value='Does interrupting stop the speech?'; document.querySelector('.scout-compose').requestSubmit()})()");
  await waitFor(`JSON.parse(sessionStorage.getItem(${JSON.stringify(threadKey)})).turns.length === ${turnsBefore + 2}`, "a typed reply sent mid-speech never arrived");
  assert.ok(await browser.evaluate("window.__voice.cancelled > "+cancelledBefore));
  assert.equal(await browser.evaluate("window.__voice.spoken.length"), spokenBefore, "the reply was spoken after the interruption");
  assert.equal(await browser.evaluate("document.querySelector('.scout-audio button:not([hidden])').textContent"), "Start voice");
  console.log("PASS sending a typed reply mid-speech interrupts Scout without speaking the reply");

  assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.scout-wing')).animationName"), "scout-wave-hello");
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,200));
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("Boolean(document.querySelector('.scout-stage'))");
  assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.scout-wing')).animationName"), "none");
  assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.scout-portrait')).transform"), "none");
  assert.equal(await browser.evaluate("document.querySelectorAll('.scout-bubble').length"), turnsBefore + 2);
  console.log("PASS reduced motion drops the Scout animation and keeps the conversation");

  // Neural voice: English replies fetch a same-origin WAV and play through Web Audio.
  await browser.evaluate("Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' }); true;");
  await browser.evaluate("window.__voice.fetch.length = 0; window.__voice.neural = 'ok'");
  await browser.evaluate("document.querySelector('[data-page=library]').click()");
  await new Promise(r=>setTimeout(r,200));
  await browser.evaluate("document.querySelector('[data-page=interview]').click()");
  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  await clickScout("Start voice");
  assert.equal(await browser.evaluate("window.__voice.ctx && window.__voice.ctx.state"), "running", "the Start voice tap did not unlock audio");
  await waitFor("window.__voice.fetch.length === 1", "an English start never requested the WAV");
  const request = await browser.evaluate("({url: window.__voice.fetch[0].url, method: window.__voice.fetch[0].method, body: window.__voice.fetch[0].body, sameOrigin: window.__voice.fetch[0].credentials})");
  assert.equal(request.url, "/api/scout/speech");
  assert.equal(request.method, "POST");
  assert.equal(request.sameOrigin, "same-origin");
  assert.deepEqual(JSON.parse(request.body), { text: "Tell me more about that." });
  await waitFor("window.__voice.source && window.__voice.source.started === 1", "the WAV was never played");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "speaking");
  assert.equal(await browser.evaluate("window.__voice.ctx.decodes"), 1);
  const micBeforeNeural = await browser.evaluate("window.__voice.started");
  await browser.evaluate("window.__voice.source.onended()");
  await waitFor("document.querySelector('.scout-stage').dataset.state === 'listening'", "the mic did not reopen after the WAV ended");
  assert.equal(await browser.evaluate("window.__voice.started"), micBeforeNeural + 1);
  await browser.evaluate("window.__voice.source.onended()");
  assert.equal(await browser.evaluate("window.__voice.started"), micBeforeNeural + 1, "a duplicate end reopened the mic");
  console.log("PASS an English reply is fetched as a same-origin WAV, played through unlocked Web Audio, and the mic reopens once it ends");

  await clickScout("End voice");
  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  await clickScout("Start voice");
  await waitFor("window.__voice.fetch.length === 2", "the second English start never requested the WAV");
  await waitFor("window.__voice.source && window.__voice.source.started === 1", "the second WAV was never played");
  const micBeforeCancel = await browser.evaluate("window.__voice.started");
  await clickScout("End voice");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "idle");
  assert.ok(await browser.evaluate("window.__voice.source.stopped >= 1"), "cancelling did not stop the WAV");
  await new Promise(r=>setTimeout(r,250));
  assert.equal(await browser.evaluate("window.__voice.started"), micBeforeCancel, "cancelling a reply reopened the mic");
  console.log("PASS cancelling a spoken reply stops the WAV without reopening the mic");

  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  await browser.evaluate("window.__voice.neural = 'pending'");
  const micBeforePending = await browser.evaluate("window.__voice.started");
  const spokenBeforePending = await browser.evaluate("window.__voice.spoken.length");
  await clickScout("Start voice");
  await waitFor("window.__voice.fetch.length === 3", "the pending request never started");
  await clickScout("End voice");
  assert.equal(await browser.evaluate("window.__voice.fetch[2].aborted"), true, "cancelling left the request running");
  await new Promise(r=>setTimeout(r,300));
  assert.equal(await browser.evaluate("window.__voice.started"), micBeforePending, "cancelling mid-request reopened the mic");
  assert.equal(await browser.evaluate("window.__voice.spoken.length"), spokenBeforePending, "a cancelled request still spoke");
  console.log("PASS cancelling a server voice request aborts it and never reopens the mic");

  await waitFor("[...document.querySelectorAll('.scout-audio button')].some(b=>b.textContent==='Start voice' && !b.hidden)");
  await browser.evaluate("window.__voice.neural = 'fail'");
  const spokenBeforeFallback = await browser.evaluate("window.__voice.spoken.length");
  await clickScout("Start voice");
  await waitFor("window.__voice.spoken.length === " + (spokenBeforeFallback + 1), "a failed WAV did not fall back to the device voice");
  assert.equal(await browser.evaluate("document.querySelector('.scout-stage').dataset.state"), "speaking");
  await settleSpeech();
  await waitFor("document.querySelector('.scout-stage').dataset.state === 'listening'");
  assert.equal(await browser.evaluate("window.__voice.spoken.length"), spokenBeforeFallback + 1, "the fallback spoke twice");
  console.log("PASS a failed WAV falls back to the device voice once");

  await browser.evaluate("document.querySelector(\"[data-page=home]\").click()");
  assert.equal(await browser.evaluate("document.activeElement.dataset.page"), "home");
  assert.equal(await browser.evaluate("document.querySelector('main.layout').hidden"), false);
  console.log("PASS browser Back, Analysis focus and mobile navigation");
} finally {
  if(browser) await browser.close();
  server.close();
  await fs.rm(coachDir,{recursive:true,force:true});
  for(const id of [original.id,second.id]) await fs.rm(new URL("../data/runs/"+id+".json",import.meta.url),{force:true});
}
