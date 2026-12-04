# Starts the API (reachable from phones on the same Wi-Fi).
#
#   scripts\run_backend.ps1            http://0.0.0.0:8000
#   scripts\run_backend.ps1 -Https       https://0.0.0.0:8000   (phone camera scanning needs this)
#
# HTTPS settings come from backend/.env or FMI_* variables (FMI_HTTPS, FMI_TLS_CERT, FMI_TLS_KEY).
# Prototype: certificates are made automatically in certs/ the first time (backend\scripts\make_cert.py).
# Real domain: set FMI_TLS_CERT / FMI_TLS_KEY to your Let's Encrypt files.
param([switch]$Https)

$ErrorActionPreference = "Stop"
$ROOT = Split-Path -Parent $PSScriptRoot
$PY = Join-Path $ROOT ".venv\Scripts\python.exe"
$backendDir = Join-Path $ROOT "backend"

if (-not (Test-Path -LiteralPath $PY)) {
    Write-Error "Python venv not found: $PY`nCreate it: python -m venv .venv"
    exit 1
}

if ($Https) { $env:FMI_HTTPS = "1" }

function Get-AppSetting([string]$Name) {
    Push-Location -LiteralPath $backendDir
    try {
        return & $PY -c "from app.config import settings; print(getattr(settings, '$Name'))"
    }
    finally {
        Pop-Location
    }
}

$uvicornArgs = @(
    "-m", "uvicorn",
    "app.main:app",
    "--host", "0.0.0.0",
    "--port", "8000",
    "--reload"
)

if ((Get-AppSetting "https") -eq "True") {
    $cert = (Get-AppSetting "tls_cert").Trim()
    $key = (Get-AppSetting "tls_key").Trim()
    if (-not (Test-Path -LiteralPath $cert) -or -not (Test-Path -LiteralPath $key)) {
        $defaultCert = [System.IO.Path]::GetFullPath((Join-Path $ROOT "certs\server.pem"))
        $certFull = [System.IO.Path]::GetFullPath($cert)
        if ($certFull -eq $defaultCert) {
            Write-Host "No HTTPS certificate yet - making one for this laptop..."
            & $PY (Join-Path $ROOT "backend\scripts\make_cert.py")
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        else {
            Write-Error "HTTPS is on but the certificate files were not found: $cert / $key"
            exit 1
        }
    }
    $uvicornArgs += @("--ssl-certfile", $cert, "--ssl-keyfile", $key)
}

Push-Location -LiteralPath $backendDir
try {
    & $PY @uvicornArgs
}
finally {
    Pop-Location
}