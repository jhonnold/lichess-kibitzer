# Deploying

How to run Lichess Kibitzer as a systemd service. The host, `proxy-dmz` (Caddy + CrowdSec), DNS for
`analysis.ccrl.live` and the Berserk build are managed in homelab, not here (see the PRD's _Deployment
requirements_, kept outside this repo). This doc says what the app needs from them.

## What the app needs

- **Node** `^20.19.0 || >=22.12.0` and npm (check `node -v`).
- **A UCI engine binary** readable and executable by the `kibitzer` user, outside `/home` (the unit sets
  `ProtectHome=true`). Default: Berserk at `/usr/local/bin/berserk`.
- **Berserk** with the `SoftNodes` option (its `uci` output lists it): the Passes are `go nodes` budgets tuned to
  the build `1d2354d` (net `berserk-6fd12bbd95c8.nn`). Production runs `main` `64dba9f` with `N_HIDDEN 1024` and net
  0048 (`sha256 86cf982e1e64…`, not published; see [Updating Berserk](#updating-berserk)): the same budgets in nodes,
  fewer nodes per second. Another engine, or a much changed Berserk, means re-measuring them.
- **Memory** per engine process: about 95 MB plus its Hash (live: 8 MB Pass 1, 64 MB Pass 2; deep analysis: 512 MB),
  plus Node's own footprint (sizing is homelab's). Each started live Job has its own pair (main MultiPV 1, Lines
  MultiPV N): the running one, and paused ones (SIGSTOP: no CPU, their memory held), about 206 MB a Pass 1 pair and
  318 MB a Pass 2 pair, held under a 2048 MB pool (estimated; `kibitzer_engine_pool_mb`). A finished Job's pair stays
  as a spare for the next Job; none run when Idle. Two more, the deep pair (main MultiPV 1, multi MultiPV 5, about
  1.2 GB together), run while a deep analysis request is pending, alongside the live ones. At live load (a new
  position about every 18 s) a few Jobs are paused at most. A paused engine never reads its stdin, so it does not exit
  when Node dies: the unit's `KillMode=mixed` (SIGKILL to the whole cgroup once the service stops) is what cleans
  them up after a crash. Keep it.
- **CPU**: one thread per copy, so up to 4 busy cores with deep analysis running (paused processes use none). Production: 6 vCPU, 4 GiB RAM.
- **Outbound HTTPS** to `lichess.org` (broadcast API and PGN stream) and `explorer.lichess.org` (opening names, only
  for Boards whose PGN has no `Opening` tag).
- **Inbound** TCP on `PORT` (default 8080) from the reverse proxy only. The app binds all interfaces.

## Install

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin kibitzer
sudo mkdir /opt/lichess-kibitzer && sudo chown "$USER": /opt/lichess-kibitzer
git clone https://github.com/jhonnold/lichess-kibitzer.git /opt/lichess-kibitzer
cd /opt/lichess-kibitzer
npm ci            # dev dependencies are needed to build
npm run build     # vite → build/public, tsc → build/src

sudo install -m 600 -o root -g root .env.example .env
sudoedit .env     # set ADMIN_PASSWORD before the first start
sudo cp deploy/lichess-kibitzer.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now lichess-kibitzer
```

The checkout is owned by the deploy user and only read by `kibitzer`. `.env` is root-only: systemd reads it
before dropping privileges. If `node` is not `/usr/bin/node` (`command -v node`), edit `ExecStart`; it must not live under `/home`
(e.g. nvm), which `ProtectHome=true` hides.

## Environment

All set in `/opt/lichess-kibitzer/.env` (template: [`.env.example`](../.env.example)). The unit adds
`NODE_ENV=production`.

| Var              | Default                                         | Notes                                                                                                             |
| ---------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PORT`           | `8080`                                          | HTTP port.                                                                                                        |
| `ADMIN_PASSWORD` | unset                                           | Unset or empty refuses every login. Also the basic-auth password of `/api/admin/metrics` (user `admin`).          |
| `DATA_FILE`      | `data/state.json` (relative to the working dir) | Set to `/var/lib/lichess-kibitzer/state.json`: the only writable dir under `ProtectSystem=strict`.                |
| `DEFAULT_ENGINE` | `berserk` (PATH lookup)                         | Engine path prefilled on the Admin page; each copy Threads=1, SoftNodes, Hash per Pass; the Lines copy MultiPV=5. |

The Archive is the Round files under `<dir of DATA_FILE>/rounds/<tourId>/<roundId>.json` (with the default
`DATA_FILE`, `/var/lib/lichess-kibitzer/rounds/`). Back that directory up with `state.json`; never edit the files by hand.

## Service

```bash
systemctl status lichess-kibitzer
journalctl -u lichess-kibitzer -f
curl -s localhost:8080/healthz          # {"ok":true}
```

- `systemctl stop`/`restart` sends SIGTERM: SSE clients are dropped, the engine gets `quit` (SIGKILL after 1 s)
  and the state and Round files are flushed. Every Event's Current Round resumes on the next start; positions missed while
  down are queued as Backfill.
- A restart logs Admins out (the cookie key is per process).
- `Restart=on-failure` restarts a crash after 5 s.

## Reverse proxy (Caddy)

```caddyfile
analysis.ccrl.live {
	reverse_proxy <kibitzer-host>:8080
}
```

- **SSE** (`/api/events`): Caddy flushes `text/event-stream` responses immediately, and the app also sends
  `Cache-Control: no-cache` and `X-Accel-Buffering: no`. Add `flush_interval -1` inside `reverse_proxy` only
  if events arrive in bursts. Nothing in front of Caddy may buffer or time out long-lived responses.
- **Trust proxy**: the app trusts `X-Forwarded-*` only from loopback and private addresses
  (`trust proxy = 'loopback, uniquelocal'`). Caddy sets `X-Forwarded-Proto` by default; with the proxy on a
  private address, `req.secure` is true and the admin cookie is `Secure`. If the proxy reaches the app from a
  public address, the cookie loses `Secure`.
- The Admin page (`/#/admin`, API under `/api/admin/`) is public behind its password.

## Metrics

`GET /api/admin/metrics` serves Prometheus text. It uses HTTP basic auth (user `admin`, password `ADMIN_PASSWORD`), not
the Admin cookie; with no `ADMIN_PASSWORD` it always answers 401.

- `kibitzer_queue_depth{tier}`: Pass 0 Jobs waiting, `current` and `backfill`. `kibitzer_queue_pass_depth{pass}`: Jobs
  waiting per Pass (`0`, `1`), deepening Jobs included
- `kibitzer_dead_letter_queue_size`: Jobs in the Dead-letter queue (every Event's)
- `kibitzer_deep_plies_left`: plies still to search over every deep analysis request (the `pass="2"` series of the Job
  metrics are deep plies, one per ply written)
- `kibitzer_engine_state{role,state}`: per engine copy (`role` `main` or `multi` for the live pair, `deep_main` or
  `deep_multi` for the deep pair), 1 for the current state (`up`, `restarting`, or `idle`: live pair with no Round,
  deep pair with no deep request), 0 for the others. `kibitzer_engine_up{role}`: 1 while up (0 both while
  restarting and when idle); `kibitzer_engine_restarts_total{role}`: crashes and failed launches since boot, each
  followed by a backoff (live processes that end with their Job are not restarts)
- `kibitzer_jobs_paused{pass}`: paused Jobs. `kibitzer_engine_processes{role}`: live engine processes (running and
  paused Jobs', and spares). `kibitzer_engine_pool_mb{kind}`: their estimated memory (`used`) and the cap (`cap`)
- `kibitzer_jobs_total{tier,pass,outcome}`: one outcome per Job run. `recorded` (an Eval, evicted Provisional ones
  included), `empty` (the search gave no scored line), `discarded` (a stopped deepening Job that got no deeper than
  the eval it would replace; a deep ply's eval refused as stale, then searched again), `dropped` (a Round swap, an
  untrack or a stop; a paused search of a position that changed or left the Queue; a deep ply also when it is gone or given up after its last crash), `interrupted` (engine
  restart), `crashed` (the engine died; requeued; for a deep ply, per lane) or `dead_lettered` (its last crash; never a
  deep ply). Deep analysis plies are `tier="backfill"`, `pass="2"`
- `kibitzer_job_duration_seconds`, `kibitzer_job_depth` and `kibitzer_job_nps` (histograms, `tier`, `pass` and
  `kind` labels; depth and nps also `role`): Jobs that recorded an Eval; `kind` is `complete` when it ran its full
  budget; duration is search time (paused time not counted); nps is the copy's last report, or for a Job that was
  paused, its nodes over its search time
- `kibitzer_lichess_requests_total{endpoint,outcome}`: every Lichess API call. `endpoint` is `event`, `round`, `pgn`
  (a past Round's games, for the import) or `explorer`; `outcome` is `ok`, `http_error`, `rate_limited` (a 429),
  `timeout`, `network` (no response, or a broken or non-JSON body) or `paused` (refused locally during the minute after a 429).
  `kibitzer_lichess_request_duration_seconds{endpoint}` (histogram): calls that got a response.
- `kibitzer_lichess_stream_connected`: the number of open Round streams that are receiving (one per Event).
  `kibitzer_lichess_stream_reconnects_total{reason}`: the stream ended and was reopened; `reason` is `eof` (Lichess
  closed it, about once a minute after a Round finishes), `http_error`, `rate_limited` or `network`
- Deprecated, to be removed: `kibitzer_lichess_rate_limited_total{source}` (`stream` or `api`) and
  `kibitzer_opening_lookups_total`; use `kibitzer_lichess_requests_total` and the reconnect `reason`
- `kibitzer_pauses_total{reason}`: running Jobs paused for another one, no work lost (`stale`: its Board moved on,
  `backfill`: a live position waited, `upgrade`: a deepening Job gave way to a lower Pass).
  `kibitzer_evictions_total{reason}`: Jobs stopped early, their search lost (`upgrade`: its Pass was turned off,
  `pool`: a paused Job stopped to make room in the pool). Deep analysis is never paused or evicted
- `kibitzer_following`: the number of registered Events. `kibitzer_follower_polls_total{event,outcome}`: Event polls
  (every 60 s) per Event (its tourId), `ok` or `error` (the Event fetch or the Round swap failed); series of removed
  Events stay. `kibitzer_follower_last_success_timestamp_seconds{event}`: when that Event was last fetched, no sample
  before the first fetch; a value more than 5 min old means that Event's follower is stale
- `kibitzer_store_writes_total{store,outcome}`: state file (`state`) and Round file (`round`) writes, `ok` or `error`
  (one per write: quick saves are coalesced). `kibitzer_store_last_save_timestamp_seconds{store}`: the last write
- `kibitzer_archive_reads_total{outcome}`: Archive list and Round reads, `ok` (a missing Round file included) or `error`
- `kibitzer_viewers`: open live streams (the Admin page counts as one)
- `kibitzer_http_requests_total{route,method,status}` and `kibitzer_http_request_duration_seconds` (histogram, same
  labels): `route` is the Express pattern (`/api/archive/:tourId/:roundId`), `<static>` for the SPA, `/api/admin/*`
  for the Admin cookie check's 401, `<unmatched>` for other 404s and 400s. `GET /api/events` is counted when the
  stream closes and has no duration sample. Scrapes appear as `route="/api/admin/metrics"`.
- `kibitzer_build_info{rev,engine}`: always 1; `rev` is the git sha `npm run build` ran on (`unknown` outside a
  checkout, or set `GIT_REV`), `engine` the file name of the configured engine path. Changes on a deploy or an
  engine swap.
- `kibitzer_process_*`, `kibitzer_nodejs_*`: Node defaults

```yaml
scrape_configs:
  - job_name: lichess-kibitzer
    scheme: https
    metrics_path: /api/admin/metrics
    basic_auth: { username: admin, password_file: /etc/prometheus/kibitzer-password }
    static_configs: [{ targets: ['kibitzer.example.org'] }]
```

Check: `curl -u admin:$ADMIN_PASSWORD https://kibitzer.example.org/api/admin/metrics | grep ^kibitzer_`

## Update

The state file lives in `/var/lib`, so a pull never touches it. A version 1 state file (from before
multi-board) is discarded at boot, with a warning in the journal: track the Round again. A version 2 file
(one Event) is migrated to version 3 (several Events) at boot; its Event becomes the Primary.

```bash
cd /opt/lichess-kibitzer
git pull
npm ci
npm run build
sudo systemctl restart lichess-kibitzer
```

If `deploy/lichess-kibitzer.service` changed: `sudo cp` it again and `sudo systemctl daemon-reload` before
the restart. If `.env.example` gained a var, add it to `.env`.

### Updating Berserk

The engine is spawned when a Round is tracked or resumed, so a new binary takes effect on the next spawn.
Production's build is not plain `main`: net 0048 is 1024 wide, so `src/nn/defs.h` has `N_HIDDEN 1024` (a local edit)
and the build passes `EVALFILE=<path to the 0048 net>`. A plain `main` build embeds the default 512-wide net. The
homelab host doc has the recipe. After building (homelab), install it and restart:

```bash
sudo install -m 755 berserk /usr/local/bin/berserk   # replaces the file; a running engine keeps the old one
sudo systemctl restart lichess-kibitzer               # resume spawns the new binary
```
