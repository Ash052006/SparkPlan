<#
.SYNOPSIS
    Make the whole SparkPlan demo live with one command.

.DESCRIPTION
    1. Ensures the backend is running on 127.0.0.1:8001.
    2. Ensures a Cloudflare Quick Tunnel is healthy; replaces a dead one.
    3. Writes the current tunnel URL into Vercel as VITE_API_BASE_URL.
    4. Redeploys the frontend to Vercel production.
    5. Verifies public health, CORS, and that the live bundle uses the tunnel.

    Requires a one-time `npx vercel@latest login` and link (project
    `spark-plan`, scope `ashes24x7`).

.PARAMETER SkipDeploy
    Only ensure the backend and tunnel; do not touch Vercel.

.PARAMETER SiteUrl
    Production frontend URL. Defaults to https://spark-plan-one.vercel.app.
#>
[CmdletBinding()]
param(
    [switch]$SkipDeploy,
    [string]$SiteUrl = "https://spark-plan-one.vercel.app"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptDir
$WebDir = Join-Path $Root "web"
$UrlFile = Join-Path $Root ".public-demo\public_url.txt"
$RepoLink = Join-Path $Root ".vercel\repo.json"
$VercelScope = "ashes24x7"
$VercelProject = "spark-plan"

function Write-Step {
    param([string]$Message)
    Write-Host "[sparkplan] $Message"
}

function Invoke-Native {
    param(
        [string]$CommandLine,
        [string]$WorkDir
    )
    Push-Location $WorkDir
    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = & cmd.exe /c $CommandLine 2>&1
        $code = $LASTEXITCODE
        return [pscustomobject]@{
            ExitCode = $code
            Output = ($output | Out-String)
        }
    } finally {
        $ErrorActionPreference = $previous
        Pop-Location
    }
}

function Test-PublicHealth {
    param(
        [string]$BaseUrl,
        [int]$Attempts = 30
    )
    for ($i = 0; $i -lt $Attempts; $i++) {
        try {
            $response = Invoke-RestMethod -Uri "$BaseUrl/health" -TimeoutSec 10
            if ($response.status -eq "ok") {
                return $true
            }
        } catch {
            # Keep retrying: DNS for a fresh Quick Tunnel can take a moment.
        }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Test-CorsPreflight {
    param(
        [string]$BaseUrl,
        [string]$Origin
    )
    try {
        $response = Invoke-WebRequest -Uri "$BaseUrl/plan" -Method Options `
            -UseBasicParsing -TimeoutSec 30 -Headers @{
                "Origin" = $Origin
                "Access-Control-Request-Method" = "POST"
                "Access-Control-Request-Headers" = "content-type"
            }
        return ($response.Headers["Access-Control-Allow-Origin"] -eq $Origin)
    } catch {
        return $false
    }
}

function Test-LiveBundle {
    param(
        [string]$FrontendUrl,
        [string]$ExpectedApiUrl,
        [int]$Attempts = 18
    )
    for ($i = 0; $i -lt $Attempts; $i++) {
        try {
            $index = Invoke-WebRequest -Uri "$FrontendUrl/" -UseBasicParsing -TimeoutSec 30
            $match = [regex]::Match($index.Content, 'assets/[^"'']+\.js')
            if ($match.Success) {
                $bundle = Invoke-WebRequest -Uri "$FrontendUrl/$($match.Value)" `
                    -UseBasicParsing -TimeoutSec 90
                if ($bundle.Content.Contains($ExpectedApiUrl)) {
                    return $true
                }
            }
        } catch {
            # The production alias can lag a fresh deployment; retry.
        }
        Start-Sleep -Seconds 5
    }
    return $false
}

# ---- 1. Backend + tunnel ----------------------------------------------------
Write-Step "Ensuring backend and Cloudflare tunnel ..."
& (Join-Path $ScriptDir "start_backend_public.ps1")

if (-not (Test-Path $UrlFile)) {
    throw "Tunnel URL file not found: $UrlFile"
}
$tunnelUrl = (Get-Content $UrlFile -Raw).Trim()
if ($tunnelUrl -notmatch '^https://[a-z0-9-]+\.trycloudflare\.com$') {
    throw "Unexpected tunnel URL: $tunnelUrl"
}
Write-Step "Tunnel URL: $tunnelUrl"

if (-not (Test-PublicHealth -BaseUrl $tunnelUrl)) {
    throw "The tunnel URL never became healthy: $tunnelUrl"
}
Write-Step "Public health is OK."

if (-not (Test-CorsPreflight -BaseUrl $tunnelUrl -Origin $SiteUrl)) {
    throw "CORS preflight failed for $SiteUrl. Check SPARKPLAN_CORS_ORIGINS in .env and restart."
}
Write-Step "CORS allows $SiteUrl."

if ($SkipDeploy) {
    Write-Step "SkipDeploy set; not touching Vercel."
    exit 0
}

# ---- 2. Vercel link ---------------------------------------------------------
if (-not (Test-Path $RepoLink)) {
    Write-Step "Linking Vercel project $VercelProject ..."
    $link = Invoke-Native -CommandLine "npx --yes vercel@latest link --yes --scope $VercelScope --project $VercelProject" -WorkDir $WebDir
    if ($link.ExitCode -ne 0) {
        Write-Host $link.Output
        throw "Vercel link failed. Run 'npx vercel@latest login' once, then retry."
    }
}

# ---- 3. Environment variable ------------------------------------------------
foreach ($environment in @("production", "preview")) {
    Write-Step "Setting VITE_API_BASE_URL for $environment ..."
    $envResult = Invoke-Native -CommandLine "npx --yes vercel@latest env add VITE_API_BASE_URL --environment $environment --value $tunnelUrl --force --yes" -WorkDir $WebDir
    if ($envResult.ExitCode -ne 0) {
        Write-Host $envResult.Output
        throw "Could not set VITE_API_BASE_URL for $environment."
    }
}

# ---- 4. Deploy --------------------------------------------------------------
Write-Step "Deploying frontend to Vercel production (this takes about a minute) ..."
$deploy = Invoke-Native -CommandLine "npx --yes vercel@latest --prod --yes" -WorkDir $WebDir
if ($deploy.ExitCode -ne 0) {
    Write-Host $deploy.Output
    throw "Vercel deployment failed."
}
Write-Step "Deployment finished."

# ---- 5. Verify the live site ------------------------------------------------
Write-Step "Verifying the live bundle contains $tunnelUrl ..."
if (-not (Test-LiveBundle -FrontendUrl $SiteUrl -ExpectedApiUrl $tunnelUrl)) {
    throw "The live bundle at $SiteUrl does not contain the tunnel URL yet."
}

Write-Host ""
Write-Host "SparkPlan is live"
Write-Host "-----------------"
Write-Host "Frontend:   $SiteUrl"
Write-Host "Backend:    $tunnelUrl (public tunnel)"
Write-Host "Health:     $tunnelUrl/health"
Write-Host "Env var:    VITE_API_BASE_URL=$tunnelUrl"
Write-Host ""
Write-Host "Tunnel URLs are temporary. Run .\go_live.cmd again after a restart;"
Write-Host "it replaces a dead tunnel and redeploys Vercel automatically."
