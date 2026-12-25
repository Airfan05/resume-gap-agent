import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import { launch } from "./cdp.mjs";

const report = {
  id: "r_fixture", job: { title: "Platform engineer" }, fit: { score: 50, met: 1, partial: 0, missing: 1 },
  requirements: [{skill: "SQL", kind: "skill", status: "met", importance: 5}, {skill: "Terraform", kind: "skill", status: "missing", importance: 5}],
  gaps: [{skill: "Terraform", kind: "skill", requirement: "Manage infrastructure with Terraform.", status: "missing", resources: []}],
  summary: "One requirement evidenced. Start with Terraform before you apply.",
  strengths: [{ skill: "SQL", evidence: "I write SQL reports." }],
  harness: { passes: 2, corrections: 0, notes: ["Terraform: evidence not found in resume, downgraded from met to missing"], summarySource: "model" },
  plan: [{week: 1, focus: "Practice", actions: ["Build a small project"]}]
};
let submissions = [];
const server = http.createServer(async (req,res) => {
  const url = new URL(req.url,"http://localhost");
  if (url.pathname.startsWith("/api/")) {
    if (url.pathname === "/api/resume/text") {
      await new Promise(resolve => setTimeout(resolve, 150));
      res.setHeader("content-type","application/json");
      return res.end(JSON.stringify({name:"sample.txt", text:"I write SQL reports for operations. ".repeat(4)}));
    }
    if (url.pathname === "/api/analyze") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      submissions.push(Buffer.concat(chunks).toString());
    }
    res.setHeader("content-type","application/json");
    return res.end(JSON.stringify(url.pathname === "/api/health" ? {model:"fixture"} : report));
  }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    const data = await fs.readFile(new URL("../public/"+file, import.meta.url));
    res.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "application/octet-stream");
    res.end(data);
  } catch {res.writeHead(404).end();}
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
let browser;
try {
  browser = await launch({width:390,height:844});
  await browser.goto("http://127.0.0.1:"+server.address().port);
  await browser.evaluate("document.querySelector('[data-group=resume][data-mode=text]').focus()");
  await browser.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Tab",windowsVirtualKeyCode:9});
  await browser.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Tab",windowsVirtualKeyCode:9});
  assert.equal(await browser.evaluate("document.activeElement.id"),"resume");
  await browser.send("Page.enable",{enableFileChooserOpenedEvent:true});
  await browser.send("Page.setInterceptFileChooserDialog",{enabled:true});
  const chooser = browser.once("Page.fileChooserOpened");
  await browser.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",text:"\r",windowsVirtualKeyCode:13});
  await browser.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",windowsVirtualKeyCode:13});
  await chooser;
  await browser.evaluate(`(() => {
    document.querySelector('[data-group=resume][data-mode=text]').click();
    document.querySelector('[data-group=job][data-mode=text]').click();
    resumeText.value = "I write SQL reports for operations. ".repeat(4);
    jobText.value = "Manage infrastructure with Terraform. ".repeat(8);
    submitBtn.click();
  })()`);
  for(let i=0;i<50 && await browser.evaluate("report.hidden");i++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(await browser.evaluate("report.hidden"),false);
  const answer = await browser.evaluate(`({
    label: document.querySelector(".short-answer .answer-label")?.textContent || "",
    body: document.querySelector(".short-answer .answer-body")?.textContent || "",
    facts: [...document.querySelectorAll(".answer-facts li")].map((li) => li.textContent),
    notes: document.querySelector(".harness-notes")?.textContent || "",
    inScoring: [...document.querySelectorAll(".verdict details p")].some((p) => p.textContent === ${JSON.stringify(report.summary)})
  })`);
  assert.match(answer.label, /Short answer/);
  assert.equal(answer.body, report.summary);
  assert.ok(answer.facts.some((t) => t.includes("SQL") && /Strongest evidence/i.test(t)), answer.facts.join(" | "));
  assert.ok(answer.facts.some((t) => t.includes("Terraform") && /Biggest gap/i.test(t)), answer.facts.join(" | "));
  assert.ok(answer.facts.some((t) => t.includes("50/100")), answer.facts.join(" | "));
  assert.match(answer.notes, /Terraform: evidence not found in resume/);
  assert.equal(answer.inScoring, false);
  assert.ok(await browser.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth+1"), "short answer overflow at 390");
  console.log("PASS short answer shows the summary, strongest evidence, biggest gap and harness checks");
  const evidence = "I maintained Terraform modules for shared infrastructure.";
  await browser.evaluate(`(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Clipboard unavailable"); } } });
    const buttons = document.querySelectorAll('.path-buttons button');
    buttons[1].click();
    if(!document.querySelector('.chosen-actions').textContent.includes('Practise Terraform')) throw Error('Missing learning action');
    buttons[0].click();
    const note = document.querySelector('.gap textarea');
    note.value = ${JSON.stringify(evidence)};
    note.dispatchEvent(new Event('input'));
    document.querySelector('.plan-actions button').click();
  })()`);
  const action = await browser.evaluate("document.querySelector('.chosen-actions').textContent");
  assert.ok(action.includes(evidence));
  const copied = await browser.evaluate("document.querySelector('.plan-actions textarea').value");
  assert.ok(copied.includes(evidence));
  assert.ok(!copied.includes("Practise Terraform"));
  await browser.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Review revised résumé').click()");
  assert.ok(await browser.evaluate("resumeText.value.endsWith("+JSON.stringify(evidence)+")"));
  assert.equal(submissions.length,1);
  await browser.evaluate("submitBtn.click()");
  for(let i=0;i<50 && submissions.length<2;i++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(submissions[1].includes(evidence));
  await browser.goto("http://127.0.0.1:"+server.address().port);
  await browser.evaluate(`(() => {
    document.querySelector('[data-group=job][data-mode=text]').click();
    jobText.value = "Manage infrastructure with Terraform. ".repeat(8);
    const transfer = new DataTransfer();
    transfer.items.add(new File(["my experience"],"sample.txt"));
    resume.files = transfer.files;
    resume.dispatchEvent(new Event("change"));
    form.requestSubmit();
    form.requestSubmit();
    if(!submitBtn.disabled) throw Error("Submit remains enabled during extraction");
  })()`);
  for(let i=0;i<50 && await browser.evaluate("report.hidden");i++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(await browser.evaluate("report.hidden"),false);
  assert.equal(submissions.length,3);
  console.log("PASS one analysis for duplicate submissions during extraction");
  console.log("PASS keyboard file picker, both decision paths, revised draft, explicit resubmission");
} finally {
  if(browser) await browser.close();
  server.close();
}

