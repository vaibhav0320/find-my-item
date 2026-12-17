# Shared Windows helpers for run_*.ps1 and servers.ps1 (dot-source only).

$script:FmiRoot = Split-Path -Parent $PSScriptRoot
$script:FmiPy = Join-Path $FmiRoot ".venv\Scripts\python.exe"
$script:FmiBackendDir = Join-Path $FmiRoot "backend"

function Assert-FmiVenv {
    if (-not (Test-Path -LiteralPath $FmiPy)) {
        throw "Python venv not found: $FmiPy`nCreate it: python -m venv .venv"
    }
}

function Get-FmiAppSetting([string]$Name) {
    Push-Location -LiteralPath $FmiBackendDir
    try {
        return (& $FmiPy -c "from app.config import settings; print(getattr(settings, '$Name'))").Trim()
    }
    finally {
        Pop-Location
    }
}

function Ensure-FmiTlsFiles {
    $cert = Get-FmiAppSetting "tls_cert"
    $key = Get-FmiAppSetting "tls_key"
    if ((Test-Path -LiteralPath $cert) -and (Test-Path -LiteralPath $key)) {
        return @{ Cert = $cert; Key = $key }
    }
    $defaultCert = [System.IO.Path]::GetFullPath((Join-Path $FmiRoot "certs\server.pem"))
    $certFull = [System.IO.Path]::GetFullPath($cert)
    if ($certFull -ne $defaultCert) {
        throw "HTTPS is on but the certificate files were not found: $cert / $key"
    }
    Write-Host "No HTTPS certificate yet - making one for this laptop..."
    & $FmiPy (Join-Path $FmiRoot "backend\scripts\make_cert.py")
    if ($LASTEXITCODE -ne 0) {
        throw "make_cert.py failed (exit $LASTEXITCODE)"
    }
    if (-not (Test-Path -LiteralPath $cert) -or -not (Test-Path -LiteralPath $key)) {
        throw "Certificate files still missing after make_cert.py"
    }
    return @{ Cert = $cert; Key = $key }
}

function Get-FmiBackendStartInfo {
    param(
        [switch]$Https,
        # --reload uses a reloader subprocess that breaks easily under Start-Process + redirected logs on Windows.
        [switch]$Background
    )

    Assert-FmiVenv
    if ($Https) { $env:FMI_HTTPS = "1" }

    $uvicornArgs = @(
        "-m", "uvicorn",
        "app.main:app",
        "--host", "0.0.0.0",
        "--port", "8000"
    )
    if (-not $Background) { $uvicornArgs += "--reload" }

    if ((Get-FmiAppSetting "https") -eq "True") {
        $tls = Ensure-FmiTlsFiles
        $uvicornArgs += @("--ssl-certfile", $tls.Cert, "--ssl-keyfile", $tls.Key)
    }

    return [PSCustomObject]@{
        FilePath         = $FmiPy
        ArgumentList     = $uvicornArgs
        WorkingDirectory = $FmiBackendDir
    }
}

function Get-FmiFrontendStartInfo {
    param([switch]$Https)

    Assert-FmiVenv
    if ($Https) { $env:FMI_HTTPS = "1" }

    if ((Get-FmiAppSetting "https") -eq "True") {
        Ensure-FmiTlsFiles | Out-Null
    }

    $feArgs = @(Join-Path $FmiRoot "scripts\serve_frontend.py")
    if ($Https) { $feArgs += "--https" }

    return [PSCustomObject]@{
        FilePath         = $FmiPy
        ArgumentList     = $feArgs
        WorkingDirectory = $FmiRoot
    }
}