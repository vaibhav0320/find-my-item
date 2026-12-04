# Start / stop both servers (API + web app) in the background with one command.
#
#   scripts\servers.ps1 start              http://localhost:8000 (API) and :8080 (web app)
#   scripts\servers.ps1 start -Https         same ports over HTTPS (+ phone setup page on :8081)
#   scripts\servers.ps1 stop                 stop both (also anything else listening on those ports)
#   scripts\servers.ps1 restart [-Https]
#   scripts\servers.ps1 reload [-Https]      same as restart
#   scripts\servers.ps1 status
#   scripts\servers.ps1 logs               follow both logs (Ctrl-C leaves the servers running)
#
# Wraps scripts\run_backend.ps1 and scripts\run_frontend.ps1. PIDs, mode, and logs live in .run\ (git-ignored).
param(
    [Parameter(Position = 0)]
    [ValidateSet("start", "stop", "restart", "reload", "status", "logs", "help")]
    [string]$Command = "help",
    [switch]$Https
)

$ErrorActionPreference = "Stop"
$ROOT = Split-Path -Parent $PSScriptRoot
$RUN = Join-Path $ROOT ".run"
$PY = Join-Path $ROOT ".venv\Scripts\python.exe"
$PORTS = @(8000, 8080, 8081)
$runBackend = Join-Path $PSScriptRoot "run_backend.ps1"
$runFrontend = Join-Path $PSScriptRoot "run_frontend.ps1"

function Show-Usage {
    @(
        "Start / stop both servers (API + web app) in the background with one command."
        ""
        "  scripts\servers.ps1 start              http://localhost:8000 (API) and :8080 (web app)"
        "  scripts\servers.ps1 start -Https         same ports over HTTPS (+ phone setup on :8081)"
        "  scripts\servers.ps1 stop"
        "  scripts\servers.ps1 restart [-Https]"
        "  scripts\servers.ps1 reload [-Https]    same as restart"
        "  scripts\servers.ps1 status"
        "  scripts\servers.ps1 logs"
    ) | Write-Host
}

function Get-ListenerPids([int]$Port) {
    $pids = [System.Collections.Generic.HashSet[int]]::new()
    try {
        Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
            ForEach-Object { [void]$pids.Add($_.OwningProcess) }
    }
    catch { }

    if ($pids.Count -eq 0) {
        $pattern = [regex]::Escape(":$Port")
        netstat -ano | ForEach-Object {
            if ($_ -match "\s$pattern\s+.*LISTENING\s+(\d+)\s*$") {
                [void]$pids.Add([int]$Matches[1])
            }
        }
    }
    return @($pids)
}

function Test-PortBusy([int]$Port) {
    return (Get-ListenerPids $Port).Count -gt 0
}

function Test-AnyPortBusy {
    foreach ($p in $PORTS) {
        if (Test-PortBusy $p) { return $true }
    }
    return $false
}

function Remove-ServerStateFiles {
    Remove-Item -LiteralPath (Join-Path $RUN "backend.pid"), (Join-Path $RUN "frontend.pid"), (Join-Path $RUN "mode") `
        -Force -ErrorAction SilentlyContinue
}

function Get-CurrentMode {
    $modeFile = Join-Path $RUN "mode"
    if (Test-Path -LiteralPath $modeFile) {
        return (Get-Content -LiteralPath $modeFile -Raw).Trim()
    }
    return "http"
}

function Get-LanIp {
    if (-not (Test-Path -LiteralPath $PY)) { return "" }
    return (& $PY -c "from app.config import detect_lan_ip; print(detect_lan_ip())").Trim()
}

function Stop-Servers {
    $pids = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($f in @("backend.pid", "frontend.pid") | ForEach-Object { Join-Path $RUN $_ }) {
        if (Test-Path -LiteralPath $f) {
            $id = [int](Get-Content -LiteralPath $f -Raw).Trim()
            if ($id -gt 0) { [void]$pids.Add($id) }
        }
    }
    foreach ($p in $PORTS) {
        foreach ($id in (Get-ListenerPids $p)) { [void]$pids.Add($id) }
    }

    if ($pids.Count -eq 0) {
        Write-Host "Nothing was running."
        Remove-ServerStateFiles
        return
    }

    foreach ($id in $pids) {
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    }

    for ($i = 0; $i -lt 50; $i++) {
        if (-not (Test-AnyPortBusy)) { break }
        Start-Sleep -Milliseconds 100
    }
    if (Test-AnyPortBusy) {
        foreach ($p in $PORTS) {
            foreach ($id in (Get-ListenerPids $p)) {
                Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
            }
        }
        Start-Sleep -Milliseconds 300
    }

    Remove-ServerStateFiles

    if (Test-AnyPortBusy) {
        Write-Error "Could not free ports $($PORTS -join ', ')."
    }
    else {
        Write-Host "Servers stopped."
    }
}

function Wait-ForUrl([string]$Url, [int]$Seconds) {
    $attempts = $Seconds * 5
    for ($i = 0; $i -lt $attempts; $i++) {
        & curl.exe -fsk -o NUL --max-time 2 $Url 2>$null
        if ($LASTEXITCODE -eq 0) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return $false
}

function Start-ServerProcess([string]$ScriptPath, [string]$LogPath, [switch]$UseHttps) {
    $httpsArg = if ($UseHttps) { "-Https" } else { "" }
    $scriptEsc = $ScriptPath.Replace("'", "''")
    $logEsc = $LogPath.Replace("'", "''")
    $command = "& '$scriptEsc' $httpsArg *>> '$logEsc' 2>&1"
    return Start-Process -FilePath "powershell.exe" `
        -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", $command) `
        -WindowStyle Hidden `
        -PassThru
}

function Start-Servers {
    if (Test-AnyPortBusy) {
        Write-Error @"
Something is already listening on one of ports $($PORTS -join ', ').
Run 'scripts\servers.ps1 stop' first (or use 'restart').
"@
    }

    if (-not (Test-Path -LiteralPath $PY)) {
        Write-Error "Python venv not found: $PY"
    }

    $mode = if ($Https) { "https" } else { "http" }
    $scheme = $mode
    New-Item -ItemType Directory -Force -Path $RUN | Out-Null
    Set-Content -LiteralPath (Join-Path $RUN "mode") -Value $mode -NoNewline
    $backendLog = Join-Path $RUN "backend.log"
    $frontendLog = Join-Path $RUN "frontend.log"
    "" | Set-Content -LiteralPath $backendLog
    "" | Set-Content -LiteralPath $frontendLog

    $backendProc = Start-ServerProcess -ScriptPath $runBackend -LogPath $backendLog -UseHttps:$Https
    Set-Content -LiteralPath (Join-Path $RUN "backend.pid") -Value $backendProc.Id -NoNewline
    $frontendProc = Start-ServerProcess -ScriptPath $runFrontend -LogPath $frontendLog -UseHttps:$Https
    Set-Content -LiteralPath (Join-Path $RUN "frontend.pid") -Value $frontendProc.Id -NoNewline

    Write-Host "Starting servers ($mode mode)..."
    $ok = $true
    if (-not (Wait-ForUrl "$scheme`://localhost:8000/api/health" 40)) {
        $ok = $false
        Write-Host "API did not start:" -ForegroundColor Red
        Get-Content -LiteralPath $backendLog -Tail 15 | Write-Host
    }
    if (-not (Wait-ForUrl "$scheme`://localhost:8080/" 40)) {
        $ok = $false
        Write-Host "Web app did not start:" -ForegroundColor Red
        Get-Content -LiteralPath $frontendLog -Tail 15 | Write-Host
    }

    if (-not $ok) {
        Stop-Servers | Out-Null
        exit 1
    }

    $ip = Get-LanIp
    Write-Host "Running."
    Write-Host "  This laptop : $scheme`://localhost:8080   (API docs: $scheme`://localhost:8000/docs)"
    if ($ip) { Write-Host "  Phone (Wi-Fi): $scheme`://$ip`:8080" }
    if ($mode -eq "https" -and $ip) { Write-Host "  Phone setup  : http://$ip`:8081   (first time only)" }
    Write-Host "  Stop with    : scripts\servers.ps1 stop      Logs: scripts\servers.ps1 logs"
}

function Show-Status {
    $mode = Get-CurrentMode
    $scheme = $mode
    $up = $false
    if (Test-PortBusy 8000) {
        Write-Host "API      : running  ($scheme`://localhost:8000)"
        $up = $true
    }
    else {
        Write-Host "API      : stopped"
    }
    if (Test-PortBusy 8080) {
        Write-Host "Web app  : running  ($scheme`://localhost:8080)"
        $up = $true
    }
    else {
        Write-Host "Web app  : stopped"
    }
    if ($up) { Write-Host "Mode     : $mode" }
    if (-not $up) { exit 1 }
}

function Show-Logs {
    New-Item -ItemType Directory -Force -Path $RUN | Out-Null
    $backendLog = Join-Path $RUN "backend.log"
    $frontendLog = Join-Path $RUN "frontend.log"
    if (-not (Test-Path -LiteralPath $backendLog)) { "" | Set-Content -LiteralPath $backendLog }
    if (-not (Test-Path -LiteralPath $frontendLog)) { "" | Set-Content -LiteralPath $frontendLog }
    Get-Content -LiteralPath $backendLog, $frontendLog -Wait -Tail 20
}

switch ($Command) {
    "start" { Start-Servers }
    "stop" { Stop-Servers }
    "restart" { Stop-Servers; Start-Servers }
    "reload" { Stop-Servers; Start-Servers }
    "status" { Show-Status }
    "logs" { Show-Logs }
    default {
        Show-Usage
        if ($Command -ne "help") { exit 1 }
    }
}