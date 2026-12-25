const origin = location.origin;

// One click, no credentials. Prefer the posting body, then fall back to the
// page, and hand the text to the app in the fragment so it never hits a server.
const selectors = [
  '[data-testid="job-description"]',
  '.jobs-description-content__text',
  '.jobs-box__html-content',
  '#jobDescriptionText',
  '[data-automation="jobAdDetails"]',
  '[data-automation-id="jobPostingDescription"]',
  'article',
  'main'
];

const code = [
  "javascript:(()=>{",
  `const q=${JSON.stringify(selectors)};`,
  "let el=null;",
  "for(const s of q){const n=document.querySelector(s);",
  "if(n&&n.innerText.trim().length>300){el=n;break}}",
  "const t=(el||document.body).innerText.trim();",
  "if(t.length<200){alert('No job text found on this page.');return}",
  `window.open(${JSON.stringify(`${origin}/#job=`)}+encodeURIComponent(t.slice(0,200000)),'_blank');`,
  "})()"
].join("");

const link = document.getElementById("bookmarklet");
link.href = code;
document.getElementById("code").value = code;

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("rga-theme", theme);
  const night = theme === "night";
  const button = document.getElementById("themeBtn");
  button.setAttribute("aria-pressed", String(night));
  button.setAttribute("aria-label", night ? "Switch to day mode" : "Switch to night mode");
}

setTheme(localStorage.getItem("rga-theme") || "day");
document.getElementById("themeBtn").addEventListener("click", () => {
  setTheme(document.documentElement.dataset.theme === "night" ? "day" : "night");
});

document.getElementById("copyBtn").addEventListener("click", async () => {
  const note = document.getElementById("copyNote");
  try {
    await navigator.clipboard.writeText(code);
    note.textContent = "Copied. Paste it as the address of a new bookmark.";
  } catch {
    document.getElementById("code").select();
    note.textContent = "Select the code below and copy it.";
  }
});
