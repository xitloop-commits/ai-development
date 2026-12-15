<#
  Lubas -- open the app in the default browser once the API server is up.

  Run at sign-in by the "Lubas App" shortcut in the Windows Startup folder
  (next to "Lubas API", which starts the server). Polls /health every 2 s
  for up to 5 minutes, then opens http://localhost:3000/ once. If the server
  never comes up, it gives up quietly (nothing opens).   (Partha 2026-12-15)
#>
param(
    [int]$Port = 3000,
    [int]$TimeoutSec = 300
)

$health = "http://localhost:$Port/health"
$app = "http://localhost:$Port/"
$deadline = (Get-Date).AddSeconds($TimeoutSec)

while ((Get-Date) -lt $deadline) {
    try {
        $r = Invoke-WebRequest -Uri $health -UseBasicParsing -TimeoutSec 3
        if ($r.StatusCode -eq 200) {
            Start-Process $app
            exit 0
        }
    } catch {
        # server not up yet
    }
    Start-Sleep -Seconds 2
}
exit 1
