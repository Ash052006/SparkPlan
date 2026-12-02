<#
.SYNOPSIS
    Verify the local backend, the Cloudflare tunnel, and the public endpoint.

.DESCRIPTION
    Checks local health, tunnel process status, public health, a public API
    response, CORS preflight for the configured frontend origin, and /auth/me.
    Exits non-zero if a required check fails.
#>
[CmdletBinding()]
param(
    [string]$Origin = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptDir
$StateDir = Join-Path $Root ".public-demo"
$StateFile = Join-Path $StateDir "state.json"
$EnvFile = Join-Path $Root ".env"

$script:Failures = 0
$script:Warnings = 0

function Write-Step {
    param([string]$Message)
    Write-Host "[sparkplan] $Message"
}

function Write-Pass {
    param([string]$Message)
    Write-Host "  PASS  $Message"
}

function Write-Fail {
    param([string]$Message)
    Write-Host "  FAIL  $Message"
    $script:Failures += 1
}

function Write-Warn {
    param([string]$Message)
    Write-Host "  WARN  $Message"
    $script:Warnings += 1
}

function Get-ConfiguredOrigin {
    if (-not (Test-Path $EnvFile)) {
        return ""
    }
    $line = Get-Content $EnvFile | Where-Object { $_ -match '^SPARKPLAN_CORS_ORIGINS=' } | Select-Object -First 1
    if (-not $line) {
        return ""
    }
    $value = ($line -split '=', 2)[1]
    $origins = $value.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ }
    $nonLocal = $origins | Where-Object { $_ -notmatch 'localhost|127\.0\.0\.1' }
    if ($nonLocal) {
        return ($nonLocal | Select-Object -First 1)
    }
    if ($origins) {
        return ($origins | Select-Object -First 1)
    }
    return ""
}

if (-not $Origin) {
    $Origin = Get-ConfiguredOrigin
}

if (-not (Test-Path $StateFile)) {
    Write-Step "No state file at $StateFile. Run start_backend_public first."
    exit 1
}

$state = Get-Content $StateFile -Raw | ConvertFrom-Json
$localBase = [string]$state.backend.url
$publicUrl = [string]$state.tunnel.url
$tunnelPid = [int]$state.tunnel.pid

Write-Host "SparkPlan public demo check"
Write-Host "---------------------------"
Write-Host "Local backend:  $localBase"
Write-Host "Public backend: $publicUrl"
Write-Host ""

# ---- Local health ------------------------------------------------------------
try {
    $localHealth = Invoke-RestMethod -Uri "$localBase/health" -TimeoutSec 10
    if ($localHealth.status -eq "ok") {
        Write-Pass "Local /health returned status=ok"
    } else {
        Write-Fail "Local /health returned an unexpected body"
    }
} catch {
    Write-Fail "Local /health is unreachable: $($_.Exception.Message)"
}

# ---- Loopback binding --------------------------------------------------------
try {
    $localUri = [System.Uri]$localBase
    $listener = Get-NetTCPConnection -LocalPort $localUri.Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($listener) {
        if ($listener.LocalAddress -in @("127.0.0.1", "::1")) {
            Write-Pass "Backend listens on loopback only ($($listener.LocalAddress):$($listener.LocalPort))"
        } else {
            Write-Fail "Backend listens on $($listener.LocalAddress), not loopback"
        }
    } else {
        Write-Fail "No listener found on port $($localUri.Port)"
    }
} catch {
    Write-Fail "Could not inspect the local listener: $($_.Exception.Message)"
}

# ---- Tunnel process ----------------------------------------------------------
$tunnelProcess = Get-Process -Id $tunnelPid -ErrorAction SilentlyContinue
if ($tunnelProcess) {
    Write-Pass "Cloudflare tunnel process is running (PID $tunnelPid)"
} else {
    Write-Fail "Cloudflare tunnel process (PID $tunnelPid) is not running"
}

# ---- Public health -----------------------------------------------------------
$publicOrigin = $null
try {
    $publicOrigin = ([System.Uri]$publicUrl).GetLeftPart([System.UriPartial]::Authority)
} catch {
    Write-Fail "Public URL is not a valid absolute URL: $publicUrl"
}

if ($publicOrigin) {
    try {
        $watch = [System.Diagnostics.Stopwatch]::StartNew()
        $publicHealth = Invoke-RestMethod -Uri "$publicUrl/health" -TimeoutSec 30
        $watch.Stop()
        if ($publicHealth.status -eq "ok") {
            Write-Pass "Public /health returned status=ok in $([int]$watch.ElapsedMilliseconds) ms"
        } else {
            Write-Fail "Public /health returned an unexpected body"
        }
    } catch {
        Write-Fail "Public /health is unreachable: $($_.Exception.Message)"
    }

    # ---- Public API response -------------------------------------------------
    try {
        $catalog = Invoke-WebRequest -Uri "$publicUrl/catalog" -TimeoutSec 30 -UseBasicParsing
        if ($catalog.StatusCode -eq 200) {
            Write-Pass "Public /catalog returned HTTP 200"
        } else {
            Write-Fail "Public /catalog returned HTTP $($catalog.StatusCode)"
        }
    } catch {
        Write-Fail "Public /catalog failed: $($_.Exception.Message)"
    }

    # ---- CORS preflight ------------------------------------------------------
    if ($Origin) {
        try {
            $preflight = Invoke-WebRequest -Uri "$publicUrl/plan" -Method Options -TimeoutSec 30 -UseBasicParsing -Headers @{
                "Origin" = $Origin
                "Access-Control-Request-Method" = "POST"
                "Access-Control-Request-Headers" = "content-type"
            }
            $allowed = $preflight.Headers["Access-Control-Allow-Origin"]
            if ($allowed -eq $Origin) {
                Write-Pass "CORS preflight allows $Origin"
            } else {
                Write-Fail "CORS preflight did not return Access-Control-Allow-Origin for $Origin"
            }
        } catch {
            Write-Fail "CORS preflight failed for $Origin : $($_.Exception.Message)"
        }
    } else {
        Write-Warn "No frontend origin configured; skipped CORS preflight"
    }

    # ---- Auth ---------------------------------------------------------------
    try {
        $me = Invoke-WebRequest -Uri "$publicUrl/auth/me" -TimeoutSec 30 -UseBasicParsing
        if ($me.StatusCode -eq 200) {
            Write-Pass "Public /auth/me returned HTTP 200"
        } else {
            Write-Fail "Public /auth/me returned HTTP $($me.StatusCode)"
        }
    } catch {
        Write-Fail "Public /auth/me failed: $($_.Exception.Message)"
    }
}

Write-Host ""
Write-Host "Summary: $($script:Failures) failure(s), $($script:Warnings) warning(s)"
if ($script:Failures -gt 0) {
    exit 1
}
exit 0
