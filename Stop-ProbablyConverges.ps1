param(
    [ValidateRange(1, 65535)][int]$Port = 8766,
    [switch]$NoPause
)
$ErrorActionPreference = 'Stop'
try {
    $appUrl = "http://127.0.0.1:$Port"
    $current = Invoke-RestMethod "$appUrl/api/lifecycle" -TimeoutSec 3
    if ($current.application -ne 'ProbablyConverges' -or -not $current.shutdown_supported) {
        throw 'This server does not support managed shutdown. Restart it with Start-ProbablyConverges.ps1.'
    }
    if ($current.active_jobs.Count -gt 0) {
        throw 'A calculation or model import is still running. Wait for it to finish, or use Stop run in the app first. Nothing was stopped.'
    }
    $serverProcessId = [int]$current.pid
    [void](Invoke-RestMethod "$appUrl/api/shutdown" -Method Post -ContentType 'application/json' -Body '{}' -TimeoutSec 5)
    Write-Host 'Shutting down ProbablyConverges...'
    $deadline = (Get-Date).AddSeconds(30)
    do {
        $serverProcess = Get-Process -Id $serverProcessId -ErrorAction SilentlyContinue
        if (-not $serverProcess) {
            Write-Host 'Shut down. No calculations were running and the web server has exited. Saved studies are kept.' -ForegroundColor Green
            if (-not $NoPause -and -not [Console]::IsInputRedirected) { [void](Read-Host 'Press Enter to close') }
            return
        }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    throw 'Shutdown was requested, but the server has not exited yet. No process was forcibly terminated.'
} catch {
    Write-Host "Shutdown not confirmed: $($_.Exception.Message)" -ForegroundColor Red
    if (-not $NoPause -and -not [Console]::IsInputRedirected) { [void](Read-Host 'Press Enter after reading the message') }
    throw
}
