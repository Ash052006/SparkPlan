<#
.SYNOPSIS
    Start the SparkPlan FastAPI backend and a Cloudflare Quick Tunnel.

.DESCRIPTION
    - Reuses a healthy backend already listening on the target port.
    - Reuses a live Cloudflare tunnel recorded in the state file.
    - Never kills unrelated processes.
    - Writes the generated trycloudflare.com URL to .public-demo/public_url.txt.

.PARAMETER Port
    Local backend port. Defaults to 8001.

.PARAMETER BindHost
    Local bind address. Defaults to 127.0.0.1 (loopback only).

.PARAMETER CloudflaredPath
    Explicit path to cloudflared.exe. Defaults to SPARKPLAN_CLOUDFLARED,
    then D:\Tools\cloudflared\cloudflared.exe, then PATH.
#>
[CmdletBinding()]
param(
    [int]$Port = 8001,
    [string]$BindHost = "127.0.0.1",
    [string]$CloudflaredPath = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptDir
$StateDir = Join-Path $Root ".public-demo"
$StateFile = Join-Path $StateDir "state.json"
$PublicUrlFile = Join-Path $StateDir "public_url.txt"
$BackendOut = Join-Path $StateDir "backend.out.log"
$BackendErr = Join-Path $StateDir "backend.err.log"
$TunnelLog = Join-Path $StateDir "tunnel.log"

New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

function Write-Step {
    param([string]$Message)
    Write-Host "[sparkplan] $Message"
}

function Test-Health {
    param([string]$BaseUrl)
    try {
        $response = Invoke-RestMethod -Uri "$BaseUrl/health" -TimeoutSec 5
        return ($response.status -eq "ok")
    } catch {
        return $false
    }
}

function Get-ListeningPid {
    param([int]$LocalPort)
    $connection = Get-NetTCPConnection -LocalPort $LocalPort -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($connection) {
        return [int]$connection.OwningProcess
    }
    return $null
}

function Get-ProcessCommandLine {
    param([int]$ProcessId)
    try {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
        if ($process) {
            return [string]$process.CommandLine
        }
    } catch {
        return $null
    }
    return $null
}

# ---- Resolve cloudflared -----------------------------------------------------
if (-not $CloudflaredPath) {
    if ($env:SPARKPLAN_CLOUDFLARED) {
        $CloudflaredPath = $env:SPARKPLAN_CLOUDFLARED
    } elseif (Test-Path "D:\Tools\cloudflared\cloudflared.exe") {
        $CloudflaredPath = "D:\Tools\cloudflared\cloudflared.exe"
    } else {
        $command = Get-Command cloudflared -ErrorAction SilentlyContinue
        if ($command) {
            $CloudflaredPath = $command.Source
        }
    }
}

if (-not $CloudflaredPath -or -not (Test-Path $CloudflaredPath)) {
    throw "cloudflared was not found. Set SPARKPLAN_CLOUDFLARED or install it (see PUBLIC_DEMO_SETUP.md)."
}

# ---- Previous state ----------------------------------------------------------
$previous = $null
if (Test-Path $StateFile) {
    try {
        $previous = Get-Content $StateFile -Raw | ConvertFrom-Json
    } catch {
        $previous = $null
    }
}

# ---- Backend -----------------------------------------------------------------
$backendPid = Get-ListeningPid -LocalPort $Port
$backendStartedByScript = $false
$backendLauncherPid = $null

if ($backendPid) {
    if (-not (Test-Health -BaseUrl "http://${BindHost}:$Port")) {
        throw "Port $Port is held by PID $backendPid but /health did not respond. Refusing to kill it."
    }
    if (
        $previous -and
        $previous.backend -and
        ([int]$previous.backend.pid -eq $backendPid) -and
        [bool]$previous.backend.started_by_script
    ) {
        $backendStartedByScript = $true
    }
    Write-Step "Reusing backend already listening on port $Port (PID $backendPid)."
} else {
    $python = Join-Path $Root ".venv\Scripts\python.exe"
    if (-not (Test-Path $python)) {
        throw "Python venv not found at $python. Run 'uv sync --extra dev' first."
    }

    Write-Step "Starting FastAPI backend on http://${BindHost}:$Port ..."
    $backendProcess = Start-Process -FilePath $python `
        -ArgumentList @(
            "-m", "uvicorn", "api.app:app",
            "--host", $BindHost,
            "--port", "$Port",
            "--proxy-headers",
            "--forwarded-allow-ips", "127.0.0.1"
        ) `
        -WorkingDirectory $Root `
        -RedirectStandardOutput $BackendOut `
        -RedirectStandardError $BackendErr `
        -PassThru -WindowStyle Hidden
    $backendPid = [int]$backendProcess.Id
    $backendLauncherPid = [int]$backendProcess.Id
    $backendStartedByScript = $true

    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        if (Test-Health -BaseUrl "http://${BindHost}:$Port") {
            break
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not (Test-Health -BaseUrl "http://${BindHost}:$Port")) {
        throw "Backend did not become healthy. See $BackendErr"
    }

    # uv's Windows venv python is a trampoline; the real uvicorn server is its
    # child and owns the listening socket. Record the listener so stop is exact.
    $listenerPid = Get-ListeningPid -LocalPort $Port
    if ($listenerPid) {
        $backendPid = [int]$listenerPid
    }
    Write-Step "Backend healthy (PID $backendPid)."
}

# ---- Tunnel ------------------------------------------------------------------
$tunnelPid = $null
$publicUrl = $null
$tunnelStartedByScript = $false

if ($previous -and $previous.tunnel -and $previous.tunnel.pid) {
    $previousTunnelPid = [int]$previous.tunnel.pid
    $previousTunnelProcess = Get-Process -Id $previousTunnelPid -ErrorAction SilentlyContinue
    $previousTunnelCommand = Get-ProcessCommandLine -ProcessId $previousTunnelPid
    if (
        $previousTunnelProcess -and
        $previousTunnelCommand -match "cloudflared" -and
        $previousTunnelCommand -match "tunnel"
    ) {
        # A live process is not enough: Quick Tunnel DNS can be revoked by
        # Cloudflare while the process keeps retrying "Tunnel not found".
        $candidateUrl = [string]$previous.tunnel.url
        if ($candidateUrl -and (Test-Health -BaseUrl $candidateUrl)) {
            $tunnelPid = $previousTunnelPid
            $publicUrl = $candidateUrl
            $tunnelStartedByScript = $true
            Write-Step "Reusing Cloudflare tunnel (PID $tunnelPid) at $publicUrl"
        } else {
            Write-Step "Recorded tunnel (PID $previousTunnelPid) is not reachable; replacing it."
            Stop-Process -Id $previousTunnelPid -Force -ErrorAction SilentlyContinue
            $exitDeadline = (Get-Date).AddSeconds(10)
            while (
                (Get-Process -Id $previousTunnelPid -ErrorAction SilentlyContinue) -and
                (Get-Date) -lt $exitDeadline
            ) {
                Start-Sleep -Milliseconds 200
            }
        }
    }
}

if (-not $tunnelPid) {
    if (Test-Path $TunnelLog) {
        $removed = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            try {
                Remove-Item $TunnelLog -Force -ErrorAction Stop
                $removed = $true
                break
            } catch {
                Start-Sleep -Milliseconds 250
            }
        }
        if (-not $removed) {
            $TunnelLog = Join-Path $StateDir ("tunnel-{0}.log" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
        }
    }

    Write-Step "Starting Cloudflare Quick Tunnel ..."
    $quotedLog = '"' + $TunnelLog + '"'
    $tunnelProcess = Start-Process -FilePath $CloudflaredPath `
        -ArgumentList @(
            "tunnel",
            "--url", "http://${BindHost}:$Port",
            "--no-autoupdate",
            "--metrics", "127.0.0.1:0",
            "--logfile", $quotedLog,
            "--loglevel", "info"
        ) `
        -WorkingDirectory $Root `
        -PassThru -WindowStyle Hidden
    $tunnelPid = [int]$tunnelProcess.Id
    $tunnelStartedByScript = $true

    $urlPattern = [regex]"https://[a-z0-9-]+\.trycloudflare\.com"
    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $TunnelLog) {
            $logText = Get-Content $TunnelLog -Raw -ErrorAction SilentlyContinue
            if ($logText) {
                $match = $urlPattern.Match($logText)
                if ($match.Success) {
                    $publicUrl = $match.Value
                    break
                }
            }
        }
        if (-not (Get-Process -Id $tunnelPid -ErrorAction SilentlyContinue)) {
            break
        }
        Start-Sleep -Milliseconds 500
    }

    if (-not $publicUrl) {
        throw "Cloudflare did not report a trycloudflare.com URL. See $TunnelLog"
    }
    Write-Step "Cloudflare Quick Tunnel ready."
}

# ---- Wait for public health --------------------------------------------------
$publicHealthy = $false
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
    if (Test-Health -BaseUrl $publicUrl) {
        $publicHealthy = $true
        break
    }
    Start-Sleep -Seconds 1
}

# ---- Persist state -----------------------------------------------------------
$state = [ordered]@{
    started_at = (Get-Date).ToString("o")
    backend = [ordered]@{
        pid = $backendPid
        launcher_pid = $backendLauncherPid
        url = "http://${BindHost}:$Port"
        started_by_script = $backendStartedByScript
        stdout_log = $BackendOut
        stderr_log = $BackendErr
    }
    tunnel = [ordered]@{
        pid = $tunnelPid
        url = $publicUrl
        started_by_script = $tunnelStartedByScript
        log = $TunnelLog
    }
}
$state | ConvertTo-Json -Depth 5 | Set-Content -Path $StateFile -Encoding UTF8
Set-Content -Path $PublicUrlFile -Value $publicUrl -Encoding UTF8

Write-Host ""
Write-Host "SparkPlan public demo is running"
Write-Host "-------------------------------"
Write-Host "Local backend:   http://${BindHost}:$Port"
Write-Host "Local health:    http://${BindHost}:$Port/health"
Write-Host "Public backend:  $publicUrl"
Write-Host "Public health:   $publicUrl/health"
Write-Host "Backend status:  $(if ($publicHealthy) { 'healthy (local + public)' } else { 'local healthy, public not confirmed yet' })"
Write-Host ""
Write-Host "Vercel environment variable:"
Write-Host "  VITE_API_BASE_URL=$publicUrl"
Write-Host ""
Write-Host "State file: $StateFile"
if (-not $publicHealthy) {
    Write-Host "Warning: the public health check has not succeeded yet. Run: .\check_backend_public.cmd"
}
