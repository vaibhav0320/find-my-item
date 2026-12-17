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
# Wraps run_backend.ps1 / run_frontend.ps1 logic via fmi_windows.ps1. PIDs, mode, and logs live in .run\ (git-ignored).
param(
    [Parameter(Position = 0)]
    [ValidateSet("start", "stop", "restart", "reload", "status", "logs", "help")]
    [string]$Command = "help",
    [switch]$Https
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "fmi_windows.ps1")
$RUN = Join-Path $FmiRoot ".run"
$PORTS = @(8000, 8080, 8081)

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
        netstat -ano | ForEach-Object {
            if ($_ -match ":$Port\s+.*LISTENING\s+(\d+)\s*$") {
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
    if (-not (Test-Path -LiteralPath $FmiPy)) { return "" }
    return (& $FmiPy -c "from app.config import detect_lan_ip; print(detect_lan_ip())").Trim()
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

function Start-FmiLoggedProcess($StartInfo, [string]$LogPath) {
  # Start python directly (not nested powershell). RedirectStandard* applies to the real server process.
    $errLog = "${LogPath}.err"
    return Start-Process -FilePath $StartInfo.FilePath `
        -ArgumentList $StartInfo.ArgumentList `
        -WorkingDirectory $StartInfo.WorkingDirectory `
        -WindowStyle Hidden `
        -RedirectStandardOutput $LogPath `
        -RedirectStandardError $errLog `
        -PassThru
}

function Write-LogTail([string]$Label, [string]$LogPath) {
    Write-Host "${Label}:" -ForegroundColor Red
    foreach ($path in @($LogPath, "${LogPath}.err")) {
        if (Test-Path -LiteralPath $path) {
            $lines = Get-Content -LiteralPath $path -ErrorAction SilentlyContinue
            if ($lines) {
                Write-Host "--- $(Split-Path -Leaf $path) ---"
                $lines | Select-Object -Last 15 | Write-Host
            }
        }
    }
}

function Start-Servers {
    if (Test-AnyPortBusy) {
        Write-Error @"
Something is already listening on one of ports $($PORTS -join ', ').
Run 'scripts\servers.ps1 stop' first (or use 'restart').
"@
    }

    Assert-FmiVenv

    $mode = if ($Https) { "https" } else { "http" }
    $scheme = $mode
    New-Item -ItemType Directory -Force -Path $RUN | Out-Null
    Set-Content -LiteralPath (Join-Path $RUN "mode") -Value $mode -NoNewline
    $backendLog = Join-Path $RUN "backend.log"
    $frontendLog = Join-Path $RUN "frontend.log"
    foreach ($path in @($backendLog, $frontendLog, "${backendLog}.err", "${frontendLog}.err")) {
        "" | Set-Content -LiteralPath $path -ErrorAction SilentlyContinue
    }

    Write-Host "Preparing backend..."
    $backendInfo = Get-FmiBackendStartInfo -Https:$Https -Background
    $backendProc = Start-FmiLoggedProcess -StartInfo $backendInfo -LogPath $backendLog
    Set-Content -LiteralPath (Join-Path $RUN "backend.pid") -Value $backendProc.Id -NoNewline

    Write-Host "Preparing frontend..."
    $frontendInfo = Get-FmiFrontendStartInfo -Https:$Https
    $frontendProc = Start-FmiLoggedProcess -StartInfo $frontendInfo -LogPath $frontendLog
    Set-Content -LiteralPath (Join-Path $RUN "frontend.pid") -Value $frontendProc.Id -NoNewline

    Write-Host "Starting servers ($mode mode)..."
    $ok = $true
    if (-not (Wait-ForUrl "$scheme`://127.0.0.1:8000/api/health" 40)) {
        $ok = $false
        Write-LogTail -Label "API did not start" -LogPath $backendLog
    }
    if (-not (Wait-ForUrl "$scheme`://127.0.0.1:8080/" 40)) {
        $ok = $false
        Write-LogTail -Label "Web app did not start" -LogPath $frontendLog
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
    $paths = @(
        (Join-Path $RUN "backend.log"),
        (Join-Path $RUN "backend.log.err"),
        (Join-Path $RUN "frontend.log"),
        (Join-Path $RUN "frontend.log.err")
    )
    foreach ($path in $paths) {
        if (-not (Test-Path -LiteralPath $path)) { "" | Set-Content -LiteralPath $path }
    }
    Get-Content -LiteralPath $paths -Wait -Tail 20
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