# Starts the API (reachable from phones on the same Wi-Fi).
#
#   scripts\run_backend.ps1            http://0.0.0.0:8000
#   scripts\run_backend.ps1 -Https       https://0.0.0.0:8000   (phone camera scanning needs this)
param([switch]$Https)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "fmi_windows.ps1")

$info = Get-FmiBackendStartInfo -Https:$Https
Push-Location -LiteralPath $info.WorkingDirectory
try {
    & $info.FilePath @info.ArgumentList
}
finally {
    Pop-Location
}
exit $LASTEXITCODE