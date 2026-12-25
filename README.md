# Resume Gap Agent

Resume to job posting gap analysis with verified course recommendations and a local Windows wrapper.

Paste a resume and a job posting. The app lists the requirements you do not meet, ranks them by importance, and attaches a course that exists. A model call proposes the gaps, code checks the evidence, and a curated course list supplies every link.

## How it flows

1. The browser extracts PDF, DOCX or text into a resume profile kept in IndexedDB. A scanned PDF falls back to the paste box.
2. The server fetches a job URL or takes pasted text, then strips the page to plain text.
3. Email, phone numbers, profile links and long ID runs are removed from both texts before any model call.
4. The model proposes requirements copied from the posting, each with a status and a quote from the resume.
5. A validator downgrades a met claim when the quote is missing from the resume or does not name the skill. A repair and critic pass can correct statuses but cannot upgrade without a grounded quote.
6. Code computes the score, gap list, courses and weekly plan. Only skill gaps receive a course.
7. The model writes a short answer, and a style check strips links, markdown and hype. A computed answer replaces it when nothing usable remains.

## Architecture

The server is `server.mjs`, with `src/agent.mjs` owning the model calls and `src/report.mjs` owning validation, scoring, gaps and the plan. `src/courses.mjs` resolves skills against `data/courses.json` and enforces a host allowlist. `src/extract.mjs` handles PDF, DOCX and HTML text. `src/classify.mjs` sorts requirements into skill, logistics, education and experience. `public/` is a framework-free interface with no remote assets. Accounts, scrypt password hashes, sessions, hourly limits and per-user run ownership live in `src/auth.mjs` and `server.mjs`. `windows/` holds a WinForms WebView2 host that starts the local server behind a random password.

## Run it

```powershell
npm ci
$env:EXPERIENTIAL_API_KEY = "<key>"
node server.mjs
```

Open `http://127.0.0.1:8097`. Copy `.env.example` for the full list of settings. Model and endpoint names use `EXPERIENTIAL_MODEL` and `EXPERIENTIAL_BASE_URL`. For a shared host, set `RGA_PASSWORD`, `RGA_REQUIRE_AUTH=1` and a signup mode, then put a tunnel in front. Accounts are stored outside git in `data/users.json`.

## Checks and limits

- `npm test` passed 190 tests on the staged tree.
- `npm run gate` runs a live 50-check suite, and `npm run linkcheck` checks every curated course URL. Neither was rerun for this publish.
- The Windows host was not rebuilt here. The Python files are not used by the app.
- Fit is keyword-level. Requirements should be read from posting text, so a page that hides them in an image gives a thin result.
- The resume profile stays in one browser. Clearing site data removes it.
- The model does not write links. A gap shows no course when the curated list has no match.
- Scores measure evidence coverage, not hiring odds.
