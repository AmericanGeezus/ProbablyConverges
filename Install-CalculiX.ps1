<#! Install the upstream Windows distribution locally; does not execute a solver. #>
$ErrorActionPreference = 'Stop'
$solverDirectory = Join-Path $PSScriptRoot 'tools\calculix'
$downloadDirectory = Join-Path $solverDirectory 'downloads'
New-Item -ItemType Directory -Force $solverDirectory, $downloadDirectory | Out-Null
$solverArchive = Join-Path $downloadDirectory 'calculix_2.23_4win.zip'
$solverUrl = 'https://www.dhondt.de/calculix_2.23_4win.zip'
Invoke-WebRequest -Uri $solverUrl -OutFile $solverArchive
# Pin the archive used for this integration; upstream changes need a deliberate update.
$archiveHash = (Get-FileHash -LiteralPath $solverArchive -Algorithm SHA256).Hash
if ($archiveHash -ne '87FC4E1721DF37370EC67D0A244BB14F9BF804B0A95DF49E2AE7369D30EC72E8') {
    throw 'The upstream archive changed. Review the new distribution before updating the recorded hash.'
}
Expand-Archive -LiteralPath $solverArchive -DestinationPath $solverDirectory -Force
Write-Host 'CalculiX 2.23 installed locally. Restart ProbablyConverges to select it.'
Write-Host 'The app prefers ccx_static.exe, which does not require the separately installed Intel MKL runtime.'
Write-Host 'No simulation or executable check was run. Upstream installation notes are retained beside the binaries.'
