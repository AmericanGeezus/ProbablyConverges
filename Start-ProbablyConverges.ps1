param(
    [ValidateRange(1, 65535)][int]$Port = 8766,
    [switch]$NoBrowser,
    [switch]$NoPause
)
$ErrorActionPreference = 'Stop'

function Wait-ForLauncherClose {
    param([string]$Message = 'Press Enter to close this launcher')
    if (-not $NoPause -and -not [Console]::IsInputRedirected) {
        [void](Read-Host $Message)
    }
}

try {
    Set-Location $PSScriptRoot
    $appUrl = "http://127.0.0.1:$Port"
    # Reuse a live app before installing dependencies or starting another server.
    $existingApp = $null
    try {
        $existingApp = Invoke-RestMethod "$appUrl/openapi.json" -TimeoutSec 3
    } catch {
        # A closed port or a non-app response is handled below or by Uvicorn.
    }
    if ($existingApp.info.title -eq 'ProbablyConverges') {
        Write-Host "ProbablyConverges is already running at $appUrl" -ForegroundColor Green
        Write-Host 'Using the existing server. Use Shut down in the app, or Stop-ProbablyConverges.ps1 when finished.'
        if (-not $NoBrowser) { Start-Process $appUrl }
        Wait-ForLauncherClose
        return
    }
    $portInUse = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $_.Port -eq $Port -and $_.Address.ToString() -in @('127.0.0.1', '0.0.0.0', '::') }
    if ($portInUse) {
        throw "Port $Port is already in use, but ProbablyConverges did not respond. Wait and retry, or launch with -Port 8767. No existing process was stopped."
    }

    $pythonPath = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $pythonPath)) {
        python -m venv .venv
        if ($LASTEXITCODE -ne 0) { throw 'Python 3.12+ is required.' }
    }
    & $pythonPath -c "import fastapi, gmsh, skfem, reportlab"
    if ($LASTEXITCODE -ne 0) {
        & $pythonPath -m pip install -r requirements.txt
        if ($LASTEXITCODE -ne 0) { throw 'Python dependency installation failed.' }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\three'))) {
        npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw 'Viewer dependency installation failed. Install Node.js/npm first.' }
    }
    Write-Host "ProbablyConverges: $appUrl"
    Write-Host 'Use Shut down in the app when finished. Closing the browser keeps the server and calculations running.'
    $serverArgs = @('-m', 'pc.serve', '--port', "$Port")
    if (-not $NoBrowser) { $serverArgs += '--open-browser' }
    & $pythonPath @serverArgs
    if ($LASTEXITCODE -notin @(0, 130, -1073741510)) {
        throw "The web server exited with code $LASTEXITCODE. See its error above."
    }
    Write-Host 'The server has stopped.' -ForegroundColor Green
} catch {
    Write-Host "ProbablyConverges could not start: $($_.Exception.Message)" -ForegroundColor Red
    Wait-ForLauncherClose 'Press Enter after reading the error'
    throw
}
