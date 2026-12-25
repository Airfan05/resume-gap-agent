import { launch } from "./cdp.mjs";

const url = process.argv[2];
const password = process.env.RGA_PASSWORD;
if (!url || !password) {
  console.error("usage: RGA_PASSWORD=... node verify/public.mjs <url> [screenshot]");
  process.exit(2);
}

const browser = await launch({ width: 390, height: 844 });
const errors = [];
browser.on("Runtime.exceptionThrown", (p) => errors.push(p.exceptionDetails?.exception?.description || "exception"));
browser.on("Log.entryAdded", (p) => {
  if (p.entry.level === "error") errors.push(p.entry.text);
});

try {
  await browser.goto(url);
  const loginPath = await browser.evaluate("location.pathname");
  if (loginPath !== "/login") throw new Error(`expected the login page, got ${loginPath}`);

  await browser.evaluate(`(() => {
    document.getElementById("user").value = "admin"; document.getElementById("pw").value = ${JSON.stringify(password)};
    document.querySelector("form").requestSubmit();
  })()`);

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await browser.evaluate("location.pathname === '/'")) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if ((await browser.evaluate("location.pathname")) !== "/") throw new Error("login did not land on the app");

  const readyDeadline = Date.now() + 30000;
  while (Date.now() < readyDeadline) {
    if (await browser.evaluate("document.documentElement.dataset.ready === '1'")) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if ((await browser.evaluate("document.documentElement.dataset.ready")) !== "1") {
    throw new Error("the app script never finished loading");
  }

  await browser.evaluate("document.getElementById('sampleBtn').click()");
  const sampleDeadline = Date.now() + 20000;
  while (Date.now() < sampleDeadline) {
    if (await browser.evaluate("document.getElementById('jobText').value.length > 400")) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  await browser.evaluate("document.getElementById('submitBtn').click()");
  const runDeadline = Date.now() + 150000;
  while (Date.now() < runDeadline) {
    if (await browser.evaluate("!document.getElementById('report').hidden && document.querySelectorAll('.gap').length > 0")) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const result = await browser.evaluate(`({
    score: document.querySelector(".score")?.textContent || "",
    gaps: document.querySelectorAll(".gap").length,
    links: document.querySelectorAll(".resource").length,
    linksOk: [...document.querySelectorAll(".resource")].every((a) => a.protocol === "https:" && a.rel.includes("noopener")),
    model: document.getElementById("modelChip").textContent,
    title: document.querySelector(".report-head h2")?.textContent || "",
    overflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
  })`);

  if (process.argv[3]) await browser.screenshot(process.argv[3], { fullPage: true });
  console.log(JSON.stringify({ ...result, errors }, null, 2));
  if (!result.gaps || !result.linksOk || !result.overflow || errors.length) process.exitCode = 1;
} finally {
  await browser.close();
}
