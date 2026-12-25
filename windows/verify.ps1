# Launches the built exe, proves the WebView2 window renders the app on its own
# loopback port behind its own random password, keeps its own node child, leaves
# unrelated servers alone, then closes it and checks the child dies with it.
# Usage: pwsh -File windows\verify.ps1 [-Exe <path>]
param(
  [string]$Exe = "$PSScriptRoot\bin\Release\net9.0-windows\ResumeGapAgent.exe"
)

$ErrorActionPreference = "Stop"
$exe = (Resolve-Path $Exe).Path
$shot = Join-Path $PSScriptRoot "shots\window.png"
New-Item -ItemType Directory -Force -Path (Split-Path $shot) | Out-Null

# A server we did not start, standing in for "some other server on this box".
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "rga-other"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$otherScript = Join-Path $tmp "rga-other-server.mjs"
$portFile = Join-Path $tmp "rga-other-port.txt"
Set-Content -Path $otherScript -Value "import http from 'node:http';import fs from 'node:fs';const h = http.createServer((q,s)=>s.end('other')).listen(0,'127.0.0.1',()=>fs.writeFileSync(process.argv[2],String(h.address().port)));"
Remove-Item $portFile -ErrorAction SilentlyContinue
$other = Start-Process -FilePath "node" -ArgumentList $otherScript, $portFile -PassThru -WindowStyle Hidden
$wait = (Get-Date).AddSeconds(15)
while (-not (Test-Path $portFile) -and (Get-Date) -lt $wait) { Start-Sleep -Milliseconds 200 }
if (-not (Test-Path $portFile)) { throw "the stand-in server did not start" }
$otherPort = (Get-Content $portFile).Trim()

# Let this run read the WebView2 page over CDP; the app itself leaves it off.
$webviewData = Join-Path $env:LOCALAPPDATA "ResumeGapAgent\WebView2\EBWebView"
$devtoolsFile = Join-Path $webviewData "DevToolsActivePort"
Remove-Item $devtoolsFile -ErrorAction SilentlyContinue
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=0"

try {
  $app = Start-Process -FilePath $exe -PassThru
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 300
    $app.Refresh()
    if ($app.HasExited) { throw "exe exited with code $($app.ExitCode)" }
    if ($app.MainWindowHandle -ne 0 -and (Test-Path $devtoolsFile)) { break }
  }
  if ($app.MainWindowHandle -eq 0) { throw "no window appeared" }

  $devtoolsPort = (Get-Content $devtoolsFile)[0].Trim()
  $page = (node (Join-Path $PSScriptRoot "verify\attach.mjs") $devtoolsPort $shot "--logout") -join "`n" | ConvertFrom-Json

  $node = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" |
    Where-Object { $_.Name -eq 'node.exe' }
  if (-not $node) { throw "no node.exe child of the window process" }
  $listen = Get-NetTCPConnection -OwningProcess $node.ProcessId -State Listen -ErrorAction SilentlyContinue
  if (-not $listen) { throw "node child is not listening" }
  $port = ($listen | Select-Object -First 1).LocalPort

  $health = curl.exe -s "http://127.0.0.1:$port/api/health"
  $rootCode = curl.exe -s -o NUL -w "%{http_code}" "http://127.0.0.1:$port/api/me"
  $loginCode = curl.exe -s -o NUL -w "%{http_code}" "http://127.0.0.1:$port/login"
  $otherCode = curl.exe -s "http://127.0.0.1:$otherPort/"

  [ordered]@{
    exe          = $exe
    windowTitle  = $app.MainWindowTitle
    nodeChildPid = $node.ProcessId
    nodePort     = $port
    pageUrl      = $page.url
    pageTitle    = $page.title
    pageHeading  = $page.h1
    pageForms    = $page.forms
    signedIn     = $page.signedIn
    afterSignOut = $page.afterSignOut
    health       = $health
    apiNoAuth    = $rootCode
    loginPage    = $loginCode
    otherServer  = $otherCode
    screenshot   = $shot
  } | ConvertTo-Json -Depth 4

  # A second copy must get its own port and child without disturbing the first.
  $second = Start-Process -FilePath $exe -PassThru
  $secondNode = $null
  $secondPort = $null
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and -not $secondPort) {
    Start-Sleep -Milliseconds 400
    if ($second.HasExited) { throw "the second copy exited with code $($second.ExitCode)" }
    $secondNode = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($second.Id)" |
      Where-Object { $_.Name -eq 'node.exe' }
    if ($secondNode) {
      $secondPort = (Get-NetTCPConnection -OwningProcess $secondNode.ProcessId -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1).LocalPort
    }
  }
  if (-not $secondPort) { throw "the second copy never started serving" }
  $secondHealth = curl.exe -s "http://127.0.0.1:$secondPort/api/health"
  $firstStillUp = curl.exe -s "http://127.0.0.1:$port/api/health"
  Write-Host "secondPort = $secondPort"

  $second.CloseMainWindow() | Out-Null
  if (-not $second.WaitForExit(20000)) { throw "the second window did not exit" }
  Start-Sleep -Milliseconds 1500
  $secondOrphan = Get-Process -Id $secondNode.ProcessId -ErrorAction SilentlyContinue
  $firstAlive = curl.exe -s "http://127.0.0.1:$port/api/health"

  if ($secondPort -eq $port) { throw "the second copy reused port $port" }
  if ($secondHealth -notmatch '"ok":true') { throw "the second copy is not serving: $secondHealth" }
  if ($firstStillUp -notmatch '"ok":true') { throw "the first copy stopped serving when the second started" }
  if ($secondOrphan) { throw "the second copy's node child survived" }
  if ($firstAlive -notmatch '"ok":true') { throw "closing the second copy broke the first" }

  if (-not $app.CloseMainWindow()) { throw "could not close the window" }
  if (-not $app.WaitForExit(20000)) { throw "window did not exit after close" }
  Start-Sleep -Milliseconds 1500

  $orphan = Get-Process -Id $node.ProcessId -ErrorAction SilentlyContinue
  $otherAlive = curl.exe -s "http://127.0.0.1:$otherPort/"
  Write-Host "orphanNodeAfterClose = $(if ($orphan) { 'ALIVE' } else { 'gone' })"
  Write-Host "appExitCode = $($app.ExitCode)"
  Write-Host "otherServerAfterClose = $(if ($otherAlive -eq 'other') { 'still running' } else { 'GONE' })"

  if ($page.url -notmatch "^http://127\.0\.0\.1:$port/") { throw "the window is not showing the app: $($page.url)" }
  if (-not $page.signedIn) { throw "the window landed on the login page" }
  if ($page.afterSignOut -notmatch "^http://127\.0\.0\.1:$port/") { throw "sign out left the window on $($page.afterSignOut)" }
  if ($health -notmatch '"auth":true') { throw "private auth is not on: $health" }
  if ($rootCode -ne "401") { throw "an unauthenticated API request got $rootCode, expected 401" }
  if ($loginCode -ne "200") { throw "the login page did not serve" }
  if ($otherCode -ne "other") { throw "the unrelated server was disturbed" }
  if ($orphan) { throw "node child survived the window" }
  if ($otherAlive -ne "other") { throw "the unrelated server was killed" }
  Write-Host "PASS"
}
finally {
  if ($app -and -not $app.HasExited) { $app.Kill($true); $app.WaitForExit(5000) | Out-Null }
  if ($second -and -not $second.HasExited) { $second.Kill($true); $second.WaitForExit(5000) | Out-Null }
  Stop-Process -Id $other.Id -Force -ErrorAction SilentlyContinue
}
