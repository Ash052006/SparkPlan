# SparkPlan Public Demo Setup

Expose the locally hosted SparkPlan backend to the internet with a Cloudflare
Quick Tunnel. The application keeps running on this laptop; nothing is migrated
to a cloud host.

## 1. Architecture

```text
Interviewer browser
        |
        | HTTPS
        v
https://<random>.trycloudflare.com  (Cloudflare edge)
        |
        | outbound-only tunnel connection
        v
cloudflared.exe  (this laptop)
        |
        | http://127.0.0.1:8001
        v
uvicorn  ->  FastAPI (api.app:app)
             |-- in-memory job queue (2 workers, max 64 pending)
             |-- in-memory rate limiter (10 plans / 60 s per client IP)
             |-- runs/ (run artifacts on disk)
             |-- arduino-cli (ESP32 compile)
             |-- PrusaSlicer (G-code)
             |-- wokwi-cli (simulation)
             `-- configured LLM provider (BuildSpec only)
```

A separately deployed frontend (Vercel) calls the tunnel URL directly. There is
no database, Redis, or message broker in the local runtime. A local PostgreSQL on
port 5432 is unrelated and is never routed through the tunnel.

### What is exposed

| Service | Address | Public? |
|---|---|---|
| FastAPI backend | `127.0.0.1:8001` | Only through the tunnel |
| Cloudflare tunnel | outbound connection | Public HTTPS URL |
| PostgreSQL | `*:5432` (unrelated) | No |
| Cloudflare metrics | `127.0.0.1:<random>` | No |
| Redis | not running locally | No |
| Vite dev server | `127.0.0.1:5173` when used | No |

The backend binds to loopback, so the Cloudflare Tunnel is the only ingress.

## 2. Installed tools

| Tool | Path | Version |
|---|---|---|
| cloudflared | `D:\Tools\cloudflared\cloudflared.exe` | 2026.11.2 |
| arduino-cli | `D:\Tools\arduino-cli\arduino-cli.exe` | 1.6.0 |
| PrusaSlicer | `D:\Tools\PrusaSlicer\prusa-slicer-console.exe` | 2.9.7 |
| wokwi-cli | `D:\Tools\wokwi-cli\wokwi-cli.exe` | 0.29.1 |

To install cloudflared on another Windows machine without admin rights:

```powershell
New-Item -ItemType Directory -Force -Path D:\Tools\cloudflared | Out-Null
Invoke-WebRequest `
  -Uri https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe `
  -OutFile D:\Tools\cloudflared\cloudflared.exe
D:\Tools\cloudflared\cloudflared.exe --version
```

No PATH or system configuration change is required. `SPARKPLAN_CLOUDFLARED` in
`.env` points at the binary.

## 3. Environment configuration

`.env` is git-ignored. Never commit it and never paste its values into chat.

Public-demo variables (names only):

| Variable | Purpose |
|---|---|
| `SPARKPLAN_CORS_ORIGINS` | Exact browser origins allowed to call the API |
| `SPARKPLAN_CORS_ORIGIN_REGEX` | Optional regex for Vercel preview deployments |
| `SPARKPLAN_SECRET_KEY` | HMAC key for signed session tokens |
| `SPARKPLAN_ALLOW_MOCK_AUTH` | `false` disables the development mock login |
| `SPARKPLAN_CLOUDFLARED` | Path to `cloudflared.exe` used by the scripts |
| `SPARKPLAN_RATE_LIMIT` | Plans allowed per client per window (default 10) |
| `SPARKPLAN_RATE_WINDOW_S` | Rate-limit window in seconds (default 60) |
| `SPARKPLAN_LLM_*` | LLM provider credentials (required for `/plan`) |
| `WOKWI_CLI_TOKEN` | Wokwi CI token (required for real simulation) |
| `SPARKPLAN_ARDUINO_CLI` | Path to `arduino-cli` |
| `SPARKPLAN_SLICER` | Path to PrusaSlicer |
| `SPARKPLAN_WOKWI_CLI` | Path to `wokwi-cli` |

The public demo is configured with:

- a locally generated 48-byte random `SPARKPLAN_SECRET_KEY`;
- `SPARKPLAN_ALLOW_MOCK_AUTH=false`;
- localhost plus the production Vercel origin in `SPARKPLAN_CORS_ORIGINS`;
- `SPARKPLAN_CORS_ORIGIN_REGEX=https://spark-plan(-[a-z0-9-]+)?\.vercel\.app`.

The production frontend for this deployment is `https://spark-plan-one.vercel.app`.
Replace the Vercel entries with your real production domain if it changes. Keep
the regex only if you want preview deployments to work.

## 4. Frontend integration (Vercel)

The variable name comes from the code, not from a guess:

```ts
// web/src/api.ts
export const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
```

Set this in the Vercel project (Production and Preview as needed):

```text
VITE_API_BASE_URL=https://<generated>.trycloudflare.com
```

Rules:

- The value must be the **public tunnel URL**, never `localhost`.
- Vite reads this at **build time**, so you must redeploy after changing it.
- Add the Vercel origin to `SPARKPLAN_CORS_ORIGINS` and restart the backend.
- A Quick Tunnel URL changes on every restart, so the Vercel variable must be
  updated and the frontend redeployed each time. Use a named tunnel with a
  custom domain (section 9) for a stable URL.

The Vite dev proxy still works locally and is unaffected.

## 5. Startup

From the repository root:

```powershell
.\start_backend_public.cmd
```

The script:

1. reuses a healthy backend already listening on port 8001;
2. otherwise starts uvicorn with proxy-header support;
3. reuses a tunnel recorded in `.public-demo/state.json` only if its public
   `/health` still answers; a dead Quick Tunnel is replaced automatically;
4. otherwise starts a Cloudflare Quick Tunnel;
5. waits for local and public `/health`;
6. writes `.public-demo/state.json` and `.public-demo/public_url.txt`;
7. prints the local URL, public URL, health status, and the exact
   `VITE_API_BASE_URL` value.

Run it twice safely: it does not create duplicate backends or tunnels.

### One command that also updates and redeploys Vercel

```powershell
.\go_live.cmd
```

This is the full "make it live" command. It:

1. runs the startup script above (replacing a dead tunnel if needed);
2. sets `VITE_API_BASE_URL` in Vercel for Production and Preview;
3. redeploys the frontend to Vercel production;
4. verifies the live JavaScript bundle contains the current tunnel URL.

Prerequisites (one time):

```powershell
cd web
npx --yes vercel@latest login
npx --yes vercel@latest link --yes --scope ashes24x7 --project spark-plan
```

The link is stored in the git-ignored `.vercel/repo.json`; the CLI also writes
`web/.env.local`, which is git-ignored. `go_live.cmd` never prints secrets.

Backend and tunnel only, without touching Vercel:

```powershell
.\go_live.cmd -SkipDeploy
```

## 6. Shutdown

```powershell
.\stop_backend_public.cmd
```

It stops only the PIDs recorded in `.public-demo/state.json`, and only when the
process command line still matches SparkPlan (`uvicorn`) or `cloudflared`. A
backend that was already running before the script is left untouched. Unrelated
processes, including PostgreSQL, are never killed.

## 7. Health check

```powershell
.\check_backend_public.cmd
```

Verifies:

- local `/health`;
- tunnel process is alive;
- public `/health` through the HTTPS URL;
- public `/catalog` returns HTTP 200;
- CORS preflight for the configured Vercel origin;
- public `/auth/me` returns HTTP 200.

Optional custom origin:

```powershell
.\check_backend_public.cmd -Origin https://spark-plan-one.vercel.app
```

## 8. Sharing the URL

The URL is printed by the startup script and stored in:

```text
.public-demo/public_url.txt
```

Share only the `https://*.trycloudflare.com` URL. Do not share the local
`127.0.0.1:8001` address; it is not reachable from outside the laptop.

## 9. Permanent custom domain (named tunnel)

A Quick Tunnel is ideal for a demo but gets a new URL on every restart. For a
stable URL you need a Cloudflare account and a domain on Cloudflare. This step
requires browser authorization and DNS changes, so do it manually.

```powershell
# 1. Authorize (opens a browser; do not share the certificate)
D:\Tools\cloudflared\cloudflared.exe tunnel login

# 2. Create a named tunnel
D:\Tools\cloudflared\cloudflared.exe tunnel create sparkplan-demo

# 3. Point a DNS record at it
D:\Tools\cloudflared\cloudflared.exe tunnel route dns sparkplan-demo demo.example.com

# 4. Create %USERPROFILE%\.cloudflared\config.yml
```

```yaml
tunnel: sparkplan-demo
credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json
ingress:
  - hostname: demo.example.com
    service: http://127.0.0.1:8001
  - service: http_status:404
```

```powershell
# 5. Run it
D:\Tools\cloudflared\cloudflared.exe tunnel run sparkplan-demo
```

Then:

- set `VITE_API_BASE_URL=https://demo.example.com`;
- add `https://demo.example.com` to `SPARKPLAN_CORS_ORIGINS`;
- restart the backend and redeploy Vercel.

For auto-start on boot, install cloudflared as a Windows service (requires
administrator rights):

```powershell
D:\Tools\cloudflared\cloudflared.exe service install
```

## 10. Security notes

- **Loopback bind:** uvicorn listens on `127.0.0.1`, not `0.0.0.0`.
- **No database exposure:** no database port is routed through the tunnel.
- **Rate limiting:** in-memory, per real client IP. Behind the tunnel the key is
  taken from `CF-Connecting-IP`, then `X-Forwarded-For`, then the socket address,
  so one visitor cannot exhaust a shared `127.0.0.1` bucket.
- **Queue bounds:** at most 2 concurrent runs and 64 pending jobs.
- **Secrets:** `.env` is git-ignored; the generated session key is never printed.
- **Mock auth:** disabled for public use. GitHub/Google OAuth is not configured,
  so `/auth/me` returns `null` and no endpoint requires a login.
- **No debug mode:** the production process runs without `--reload`; internal
  exceptions are converted to safe error payloads.
- **Uploads:** none. Only generated artifacts are downloadable.
- **API docs:** `/docs` and `/openapi.json` remain reachable. They are not debug
  endpoints, but disable them if you do not want the API surface public.

A Quick Tunnel is a public URL: anyone who has it can submit plans and consume
your LLM/Wokwi quota. Share it only with the interviewer and stop the tunnel
when the demo ends.

## 11. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `cloudflared was not found` | Binary missing or wrong path | Set `SPARKPLAN_CLOUDFLARED` or install to `D:\Tools\cloudflared` |
| Port 8001 already in use, `/health` fails | Another process holds the port | Inspect with `Get-NetTCPConnection -LocalPort 8001`; do not kill blindly |
| Public URL does not resolve | Local DNS cache/propagation | Retry after a few seconds; `Resolve-DnsName <host> -Server 1.1.1.1` |
| Public URL stops resolving while the tunnel process is alive | Cloudflare revoked the Quick Tunnel (`Tunnel not found`) | Run `.\go_live.cmd`; it replaces the tunnel and redeploys Vercel |
| Submitting a prompt returns `HTTP 405` | Frontend is posting to its own Vercel origin, not the tunnel | Run `.\go_live.cmd`; it sets `VITE_API_BASE_URL` and redeploys |
| Browser shows a CORS error | Origin missing from config | Add it to `SPARKPLAN_CORS_ORIGINS` and restart the backend |
| Frontend calls Vercel instead of the tunnel | `VITE_API_BASE_URL` missing at build time | Set it in Vercel and redeploy |
| `429 rate_limited` | More than 10 plans/minute from one IP | Wait for `Retry-After`, or raise `SPARKPLAN_RATE_LIMIT` |
| `503 llm_configuration_error` | LLM variables missing/invalid | Check `SPARKPLAN_LLM_*` without printing the key |
| Simulation is `unverified` | A part has no Wokwi representation | Expected limitation; check the stage issue code |
| Quick Tunnel URL changed | Tunnel restarted | Update `VITE_API_BASE_URL` in Vercel and redeploy |

Logs:

- `.public-demo/backend.err.log`
- `.public-demo/backend.out.log`
- `.public-demo/tunnel.log`

## 12. Verification performed

Date: 2026-12-02 and 2026-12-03, on the Windows host itself.

| Check | Result |
|---|---|
| cloudflared installed and runs | PASS (`2026.11.2`) |
| Local `/health` | PASS |
| Backend listens on loopback only | PASS (`127.0.0.1:8001`) |
| Public HTTPS `/health` | PASS (HTTP 200) |
| Public `/catalog` | PASS (HTTP 200) |
| CORS preflight for the production Vercel origin | PASS (`https://spark-plan-one.vercel.app`) |
| CORS preflight for a Vercel preview origin (regex) | PASS |
| CORS preflight for an unlisted origin | PASS (rejected) |
| Public `/auth/me` | PASS (HTTP 200) |
| Public SSE `/runs/{id}/events` | PASS (`event: update`, `event: complete`) |
| Public artifact download `/runs/{id}/files/spec.json` | PASS (HTTP 200) |
| Public bundle `/runs/{id}/bundle.zip` | PASS (HTTP 200, ~5.1 MB) |
| Full `POST /plan` through the tunnel | PASS (`status=ok`, all stages passed) |
| Vercel live bundle contains the current tunnel URL | PASS |
| Dead Quick Tunnel detected and replaced | PASS |
| `go_live.cmd` end to end (start, env, deploy, verify) | PASS |
| Stop script removes public access | PASS (public and local unreachable) |
| Stop script leaves PostgreSQL running | PASS |
| Restart produces a new URL and stays healthy | PASS |
| Duplicate start is idempotent | PASS (one backend, one tunnel) |

**UNVERIFIED:** access from a genuinely external network or device. The public
URL was tested from the same laptop, which still traverses Cloudflare's edge but
does not prove reachability from another ISP or country. Ask the interviewer to
open the URL, or test from a phone on mobile data.

## 13. Limitations

- Quick Tunnel URLs are temporary and change on every restart.
- The laptop must stay powered on, awake, and connected to the internet.
- The tunnel only exists while `cloudflared` is running.
- Closing the terminal can stop the script's child processes; use the stop
  script rather than killing terminals.
- Windows sleep or network changes can drop the tunnel; restart the script.
- A free Quick Tunnel has no availability guarantee.
- The frontend must be rebuilt on Vercel whenever the tunnel URL changes.
