# Windows desktop host

A WinForms window that runs the resume-gap-agent locally and shows it in WebView2,
so the app opens like a desktop program instead of a browser tab.

Binary: `windows\bin\Release\net9.0-windows\ResumeGapAgent.exe` (framework-dependent,
WebView2 SDK DLLs sit beside it).

## Open it

Double-click the exe, or:

```powershell
& ".\windows\bin\Release\net9.0-windows\ResumeGapAgent.exe"
```

Rebuild after changing `Program.cs` or pulling changes:

```powershell
dotnet build windows\ResumeGapAgent.csproj -c Release
```

Requirements:

- .NET 9 desktop runtime (`Microsoft.WindowsDesktop.App 9.0.0`)
- WebView2 runtime (Edge WebView2 Runtime 158.x)
- `node` on `PATH` (`C:\Program Files\nodejs\node.exe`)

Nothing is installed globally and no files outside `windows\bin`, the repo and
`%LOCALAPPDATA%\ResumeGapAgent` are written.

## What it does on launch

1. Finds the project root by walking up from the exe until it sees `server.mjs`
   (override with `RGA_ROOT`).
2. Takes the first free loopback port in 48173-48192 (else any free port), so one
   copy keeps a stable browser origin - that is what preserves the saved resume
   profile - and a second copy simply moves to the next port. It starts
   `node server.mjs` on that port as its own child process, with a fresh random
   password in `RGA_PASSWORD` and `RGA_REQUIRE_AUTH=1`. The password is unique to
   each launch and never reused.
3. Polls `GET /api/health` until the server answers, then signs in over HTTP with
   that password and copies the returned `rga_session` cookie into the WebView2
   cookie jar for `127.0.0.1`. The browser form never appears; the password is
   never shown and never leaves the process.
4. Loads `http://127.0.0.1:<port>/` in the window.

So the loopback port is private to this window even though it is unauthenticated
from the outside: any other client gets `302 /login` and cannot guess the
password.

## Links and lifecycle

- Anything pointing outside `127.0.0.1:<its own port>` (new window, `target=_blank`,
  top-level navigation) is cancelled inside the view and handed to the default
  browser through `ShellExecute`. Only `http`/`https` are opened.
- Closing the window kills its own `node` child (whole process tree). It never
  enumerates or stops other node processes, so other servers, the `npm start`
  instance and a second copy of this window are untouched. Two copies run side by
  side on 48173 and 48174 when they are started one after the other.
- The app's own "Sign out" would land on a login page whose password the user
  does not have, so the host signs in again and returns to the app.
- WebView2 profile data lives in `%LOCALAPPDATA%\ResumeGapAgent\WebView2`.

## Verify

```powershell
pwsh -NoProfile -File windows\verify.ps1
```

It starts an unrelated stand-in server, launches the exe, attaches to the window
over CDP and asserts:

| Check | Expected |
| --- | --- |
| window title | `Resume Gap Agent` |
| page URL | `http://127.0.0.1:<node port>/` |
| page heading | `See where your resume meets the role.` |
| session | signed in, no login form |
| `GET /api/health` | `"auth":true` (private password required) |
| `GET /api/me` without cookie | `401` |
| `/login` | `200` |
| after visiting `/login` | back on `/` (host re-signs in) |
| stand-in server | still answering during and after |
| second copy | own port (not 48173), own node child, first copy still serving |
| after closing the second copy | its node child gone, first copy still serving |
| after closing the window | node child gone, stand-in server still alive |

It writes `windows\shots\window.png` from the page itself, for a visual check.
