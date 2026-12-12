# Owner-run helper: exchange a Threads authorization code for a long-lived token and save it to a
# temporary, git-ignored file (.secrets/threads-token.tmp). The token is never printed.
# A second step registers that file as the Worker secret THREADS_TOKEN and deletes the file.
# You type two hidden values at the prompts: the Threads app secret and the authorization code (or the whole redirect URL).
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/register-threads-token.ps1
Set-Location (Join-Path $PSScriptRoot '..')
$env:THREADS_APP_ID = '4513631485634057'
$env:THREADS_REDIRECT_URI = 'https://promo-bot.assist-tools-jp.workers.dev/'
$token = node scripts/threads-exchange.mjs
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($token)) {
  Write-Host 'FAILED: no token was produced, nothing was saved.'
  exit 1
}
New-Item -ItemType Directory -Force -Path '.secrets' | Out-Null
$path = Join-Path (Get-Location) '.secrets/threads-token.tmp'
[System.IO.File]::WriteAllText($path, $token.Trim())
Remove-Variable token
Write-Host 'OK: token saved to .secrets/threads-token.tmp (not shown). Tell Claude: it will be registered and the file deleted.'
