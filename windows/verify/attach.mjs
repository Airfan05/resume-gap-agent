// Attaches to the WebView2 DevTools endpoint the host app exposes and reports
// what the window is actually rendering. Usage: node attach.mjs <port> <png>
const port = process.argv[2];
const shotPath = process.argv[3];
if (!port) throw new Error("usage: node attach.mjs <port> [png path]");

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error(`no page target: ${JSON.stringify(targets)}`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 1;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

const probe = await send("Runtime.evaluate", {
  expression: `JSON.stringify({
    url: location.href,
    title: document.title,
    h1: document.querySelector("h1")?.innerText || null,
    forms: document.querySelectorAll("form").length,
    signedIn: !/^\\/login/.test(location.pathname)
  })`,
  returnByValue: true
});

const result = JSON.parse(probe.result.result.value);

// Proves the window cannot be parked on the login page: the host signs in again.
if (process.argv.includes("--logout")) {
  await send("Runtime.evaluate", { expression: "location.href = '/login'" });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const again = await send("Runtime.evaluate", {
    expression: "JSON.stringify({ url: location.href })",
    returnByValue: true
  });
  result.afterSignOut = JSON.parse(again.result.result.value).url;
}

if (shotPath) {
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const fs = await import("node:fs");
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, "base64"));
  result.screenshot = shotPath;
}
ws.close();
console.log(JSON.stringify(result, null, 2));
