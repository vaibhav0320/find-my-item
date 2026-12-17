# Serves the static frontend (see scripts\serve_frontend.py).
#
#   scripts\run_frontend.ps1            http://0.0.0.0:8080
#   scripts\run_frontend.ps1 -Https       https://0.0.0.0:8080, plus a phone setup page on http://0.0.0.0:8081
param([switch]$Https)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "fmi_windows.ps1")

$info = Get-FmiFrontendStartInfo -Https:$Https
Push-Location -LiteralPath $info.WorkingDirectory
try {
    & $info.FilePath @info.ArgumentList
}
finally {
    Pop-Location
}
exit $LASTEXITCODE