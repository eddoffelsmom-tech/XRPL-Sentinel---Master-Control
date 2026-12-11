# XRPL Sentinel (TypeScript / Next.js build)

Read-only cross-market radar + risk gateway + watchdog for the XRPL DEX.
**No signing endpoint exists in the web layer** (enforced by `tests/invariants.test.ts`).

Built this pass: **Item 1** (ExecutionGateway / RiskLedger / hygiene), **Item 2** (Sentinel Radar),
**Item 11** (phone web view, PIN auth, ntfy push), **Item 13 (partial)** (watchdog, glitch filter, redaction).
See `docs/HANDOFF.md` for the locked contracts and what is next.

## Run

```bash
npx drizzle-kit push        # create tables
npm run build && npm start  # Hub starts automatically (src/instrumentation.ts)
npx vitest run              # 62 tests, no DB or network needed
```

Works identically on Linux and Windows (Node + Postgres only; no native deps, no shell scripts required).

## Configuration (environment)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection (already set) |
| `SENTINEL_WEB_TOKEN` | PIN/token for the web view. **Unset = open local mode** (remote kill disabled, Cloudflare-tunnel traffic refused) |
| `SENTINEL_FEED_MODE` | `live` (default) or `sim` (clearly-labelled simulator; never trade-eligible) |
| `NTFY_TOPIC` / `NTFY_SERVER` / `NTFY_TOKEN` | Optional phone push. Only actionable signals + warn/critical health are pushed (max 12/h) |
| `SENTINEL_ALLOW_MAINNET=1` | Host-side unlock for mainnet (still needs per-trade confirmation) |
| `SENTINEL_LOG_LEVEL` | `debug`/`info`/`warn`/`error` |
| `SENTINEL_DISABLE=1` | Don't start the Hub (build/CI) |

Tunables (radar thresholds, risk caps, DEX asset, CEX source order) live in `sentinel_settings`
(JSON per key, versioned). Defaults are in `src/lib/sentinel/settings.ts`. **Never put secrets there.**

## Phone access

1. Set `SENTINEL_WEB_TOKEN` to a long random string (this is your PIN).
2. Same Wi-Fi: open `http://<pc-ip>:3000` on the phone and enter the PIN.
3. Anywhere, no router ports: `cloudflared tunnel --url http://localhost:3000` and open the
   printed `https://….trycloudflare.com` URL. The token is mandatory when traffic arrives via the tunnel.
4. Push: install the ntfy app, subscribe to a hard-to-guess topic, set `NTFY_TOPIC` to it.

The only write action the web layer has is **engage kill switch** (fail-safe direction, token mode only).
Release it on the host: `node scripts/sentinel-release-kill.mjs`.

## Layout

```
src/lib/sentinel/
  hub.ts organ.ts eventbus.ts settings.ts store.ts bootstrap.ts   # spine
  risk.ts gateway.ts signers.ts killswitch.ts                    # Item 1 (pure policy / single choke point)
  radar-math.ts glitch.ts feeds/{cex,xrpl,sim}.ts organs/radar.ts # Item 2
  watchdog-logic.ts organs/watchdog.ts organs/notifier.ts         # Item 13 (partial) + push
  auth.ts redact.ts log.ts snapshot.ts                            # Item 11 / hygiene
src/app/        # read-only web UI + /api/{state,login,logout,kill,health}
tests/          # vitest
```
