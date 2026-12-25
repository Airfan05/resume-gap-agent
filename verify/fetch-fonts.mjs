import fs from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), "public", "fonts");
fs.mkdirSync(dir, { recursive: true });
const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const families = [
  { css: "https://fonts.googleapis.com/css2?family=Instrument+Serif&display=swap", slug: "instrument-serif" },
  { css: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&display=swap", slug: "plex-sans" },
  { css: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&display=swap", slug: "plex-mono" }
];

const out = [];
for (const family of families) {
  const css = await (await fetch(family.css, { headers: { "user-agent": ua } })).text();
  const blocks = css.split("@font-face").slice(1);
  for (const block of blocks) {
    if (!/U\+0000-00FF/.test(block)) continue;
    const weight = (block.match(/font-weight:\s*(\d+)/) || [])[1] || "400";
    const style = (block.match(/font-style:\s*(\w+)/) || [])[1] || "normal";
    // One weight per family: the design uses size and colour for hierarchy.
    if (weight !== "400" || style !== "normal") continue;
    const url = (block.match(/url\((https:\/\/[^)]+\.woff2)\)/) || [])[1];
    if (!url) continue;
    const file = `${family.slug}-${weight}${style === "italic" ? "-italic" : ""}.woff2`;
    const res = await fetch(url, { headers: { "user-agent": ua } });
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(path.join(dir, file), buf);
    out.push({ file, weight, style, bytes: buf.length });
  }
}
console.log(JSON.stringify(out, null, 2));
