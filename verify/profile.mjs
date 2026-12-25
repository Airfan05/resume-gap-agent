import "../test/setup-env.mjs";
import assert from "node:assert/strict";
import { createServer } from "../server.mjs";
import { launch } from "./cdp.mjs";

const text = [
  "EXTRACURRICULAR", "Mentored student robotics teams.",
  "Academic background", "BSc in Computer Science", "Dean’s List", "Additional qualification",
  "Technical skills", "SQL, Python", "Skills", "Go, R",
  "Contact details", "casey@example.org", "+60 12-345 6789",
  "Community notebook", "Ran a workshop for new volunteers."
].join("\n");
const server = createServer();
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await launch({ width: 390, height: 844, mobile: true });
  const read = expression => browser.evaluate(expression);
  async function waitFor(expression) {
    for (let i = 0; i < 80; i++) {
      if (await read(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    assert.fail("Profile did not reach " + expression);
  }
  await browser.goto(url);
  await read(`(async () => {
    const store = await import('/profile.js');
    await store.saveProfile({ name: 'sample.txt', text: ${JSON.stringify(text)}, details: { displayName: 'Extracurricular' } });
    localStorage.setItem('rga:name', 'Casey Tan');
    localStorage.setItem('rga:role', 'Intern');
  })()`);
  await browser.goto(url + "/profile");
  await waitFor("document.querySelector('#facts dd')?.textContent === 'Casey Tan'");
  assert.equal(await read("document.querySelector('#displayName').value"), "Casey Tan");
  assert.equal(await read("document.querySelector('#identityName').textContent"), "Casey Tan");
  const sections = await read("document.querySelector('#profileSections').innerText");
  for (const line of text.split("\n")) assert.ok(sections.includes(line), line);
  assert.ok(await read("document.documentElement.scrollWidth <= 390"));
  await read("document.querySelector('#editFacts').click(); document.querySelector('#pf-fact-location').value = 'Ipoh'; document.querySelector('#factEditor').requestSubmit()");
  await waitFor("document.querySelector('#facts').innerText.includes('Ipoh')");
  await read("document.querySelector('#displayName').value = 'Casey Lee'; document.querySelector('#saveIdentity').click()");
  await waitFor("document.querySelector('#facts dd').textContent === 'Casey Lee'");
  await read(`(()=>{
    const card = [...document.querySelectorAll('.pf-section')].find(c => c.querySelector('h3').textContent === 'Academic background');
    card.querySelector('.pf-section-head button').click();
    card.querySelector('textarea').value += '\\nResearch scholarship';
    card.querySelector('.pf-editor button').click();
  })()`);
  await waitFor("document.querySelector('#facts').innerText.includes('Research scholarship')");
  await browser.goto(url + "/profile");
  await waitFor("document.querySelector('#facts dd')?.textContent === 'Casey Lee'");
  assert.ok(await read("document.querySelector('#facts').innerText.includes('Ipoh')"));
  const saved = await read("import('/profile.js').then(s => s.loadProfile()).then(p => p.text)");
  assert.ok(saved.startsWith("Casey Lee\n"));
  for (const line of text.split("\n")) assert.ok(saved.includes(line), line);
  assert.ok(saved.includes("Research scholarship"));
  await browser.screenshot("shots/profile-summary-390.png");
  await browser.goto(url);
  await waitFor("document.querySelector('#profileMeta').textContent.includes('Casey Lee')");
  await browser.goto(url + "/profile");
  await waitFor("!document.querySelector('#forgetProfile').disabled && !document.querySelector('#resumeFacts').hidden");
  await read("document.querySelector('#forgetProfile').click()");
  await waitFor("document.querySelector('#resumeFacts').hidden && document.querySelector('#profileSections').hidden");
  assert.equal(await read("document.querySelector('#identityName').textContent"), "Casey Lee");
  console.log("PASS profile migration, complete extracted text, summary and source edits, reload, analyser, and forget on mobile");
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
