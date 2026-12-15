# Deploy and machine sync

Two always-on machines serve this repo, both as **production builds** (`bin/pi-web.js` → `next start`), not `next dev`. A source change reaches a machine only after commit → push → rebuild → service restart there. The dev workflow in the Quick Start (`npm run dev`) is separate and temporary; the resident services below survive reboots via launchd KeepAlive.

| Machine | Repo | Service label | Binds |
| --- | --- | --- | --- |
| mm (hub, this clone) | `~/Projects/pi-web` | `com.agegr.pi-web` | `0.0.0.0:30141` |
| mba (office) | `~/Projects/pi-web` | `ai.agegr.pi-web` (runs `~/.pi-web/run.sh`) | Tailscale IP only, password from `~/.pi-web/password` |

## Publish: push to the fork

`git push fork main` — the `fork` remote is `lwx475784/pi-web` (see [issue-tracker.md](issue-tracker.md) for the `gh --repo` rule). `origin` is upstream; never push there. Done when `git log fork/main..main` is empty after a fetch.

## Rebuild and restart on mm

1. `npm install` first when `package.json` moved since the last sync — node_modules has lagged a pi upgrade here before (1.8.0 against a 1.9.0 manifest), and tests plus the build then fail on the stale package. Done when `node -p "require('./node_modules/@earendil-works/pi-coding-agent/package.json').version"` matches the manifest.
2. `npm test` green, then `npm run build`. Done when the build exits 0 and `.next/BUILD_ID` changed.
3. `launchctl kickstart -k gui/$(id -u)/com.agegr.pi-web`, then `curl -s -o /dev/null -w "%{http_code}" http://localhost:30141/` returns 200.

Restarting is the **last** step of a task, never in the middle: an agent session hosted through pi-web on mm loses its reply stream when the service restarts (the turn ends with no result delivered). Kickstarting also replaces a plain `kill` — KeepAlive brings the service back either way, so there is no "stop" state to reach.

Docs-only changes (`.md` files) are not bundled: commit, push and `git pull` on mba are enough; skip the rebuild and restart.

## Sync mba

```sh
ssh mba
cd ~/Projects/pi-web
git pull --ff-only          # main tracks fork/main
export PATH="/Users/leiqingdong/.local/share/pi-node/node-v22.23.2-darwin-arm64/bin:$PATH"   # mba's default node is v20; pi-web rejects it
npm install                 # only when package.json or package-lock.json moved
npm run build               # only when app code moved
launchctl kickstart -k gui/$(id -u)/ai.agegr.pi-web
```

Done when `curl -s -o /dev/null -w "%{http_code}" http://$(/usr/local/bin/tailscale ip -4 | head -1):30141/login` returns 200 (307 on `/` is the password redirect, expected). Confirm the new code shipped by grepping a distinctive string of the change under `.next/static/` — a stale build serves the old bundle silently.

`run.sh` refuses to start without the password file and a Tailscale address, and launchd retries; a service that stays down after a kickstart means one of those two is missing, not a build problem.

## Traps

- **Two Next.js servers share port 30141's history**: if a machine serves code that predates an edit, suspect a stale `.next` or a second listener before touching the source. `lsof -nP -iTCP:30141 -sTCP:LISTEN` names the process; `ps -o lstart=,command= -p <pid>` shows when it started.
- **`npm run build` while `npm run dev` runs** pollutes `.next` and breaks the dev server (Quick Start); stop the dev server first or wait for it.
- The lockfile may pick up npm-metadata churn (`"libc"` fields dropping out) after an `npm install` on a newer npm; commit it as its own `chore(deps)` so the next install leaves no diff.