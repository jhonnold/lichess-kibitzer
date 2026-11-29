# Plan: pause-and-resume live Queue (search-budgets ADR 0001), stacked PRs

## Context

ADR 0001's node budgets are already built (#85–#89): `go nodes` 1M / 10M with SoftNodes, `ucinewgame` per search, Hash 8 / 64, each copy on its own budget. Still to build is the "New" queue in the ADR: **preempt-resume**. Today, preemption (`stale`, `backfill`, `upgrade`) stops the running search, keeps its result only if it is deeper (keep-if-deeper), and starts the Job again from scratch. A Pass 2 Job evicted at 95% costs 1.95× its work. In the new queue, each started Job owns its own processes, and preemption sends `SIGSTOP`, so no work is lost. Node budgets make this safe: `movetime` would not be, and the ADR's pause tests show results identical to a run with no pause.

Pass numbering: in code, Pass index 0 = ADR "Pass 1" (1M) and index 1 = "Pass 2" (10M). This plan uses code indices.

Decisions (2026-11-28, with the user):

- Live slice: unchanged. A live position never pauses another live one; the current tier stays FIFO.
- Pool cap: **2048 MB**, estimated as Σ (49 MB + Hash) per live process. It is a constant, not an Admin setting.
- Pool full: drop the paused Job with the **least work done** (fewest main nodes). Keep-if-deeper applies to it, and it restarts from scratch later.
- Pausing a Pass 0 Job writes a **Provisional eval** from its partial Lines right away, as eviction does today, so the previous move keeps its mark.
- **Started Jobs go first within their own (Pass, tier)**: shortest remaining work first, which keeps the number of paused pairs small. This is the only change to the Queue order.
- Measured on `coder` (real Berserk): spawn → `uciok` → options → `readyok` takes **3.3 ms**. `ucinewgame` takes 1 ms at 8 MB, and Hash 8→64 plus `ucinewgame` takes 10 ms. ⇒ **No process reuse**: spawn a pair per Job and quit it when the Job ends.

## Design

**Engine (`src/engine/engine.ts`)**

- Add `pause()` (SIGSTOP) and `resume()` (SIGCONT), plus a `paused` flag.
- `quit()` and `stop()` on a paused process send SIGCONT first. Otherwise `quit` waits its 1 s and then SIGKILLs.
- `kill()` already works on a stopped process.
- `test/fixtures/fake-uci.mjs`: `go nodes N` counts **ticks** (a fixed number of nodes per `setInterval` step) instead of `setTimeout(n/nps)`. After SIGCONT, an overdue timeout would fire at once, as `movetime` does, so pause tests would pass for the wrong reason. Reported nodes stay as today (1.15 N at the end).

**Queue (`shared/queue.ts`)**

- `Job.started?: boolean`.
  - `compare`: after Pass and tier, a started Job goes first, then the existing `since` rules.
  - The pause requeue sets it. `Queue.markStarted(boardId, ply, false)` clears it when a paused Run is dropped for the pool, so the Job stays queued and restarts from scratch.
- `Queue.take(boardId, ply)`: removes and returns a queued Job (used when a paused Run finishes or crashes).

**Processes per Job (`src/scheduler.ts`)**

- `copies` stays as **per-role launch health only**: `backoff`, `restarts`, `cancelRestart`, `launchFailed`, and no standing `engine`. The `Copy`/`newCopy` type in `src/engine-copy.ts` is unchanged, because `DeepScheduler` shares it. Only the live scheduler's use of it changes.
- **Deliberate exits are not crashes.** Every intentional `quit()`/`kill()` first sets `run.stop` (`done`, `reap`, `pool`, `drop`, `restart`), as `halt` does today.
  - The exit handler and `finish` branch on `run.stop`. Only `stop === null` (or a running search's `preempt`) counts as a crash.
  - A crash increments `restarts`, gates the role and calls `queue.crashed()`.
  - A Job-end quit does none of that.
  - `reap` and `pool` never call `crashed()`. `pool` never calls `take()`, so its Job stays queued.
  - `scheduleRestart` becomes a backoff gate that wakes the loop. It no longer launches.
  - `wantEngines`, `ensureEngine`, `idleEngines` and `quitEngines` reduce to the gate plus "kill every started Run".
- A Job start launches main and multi (`launchEngine` per Run, reusing `copyOptions`).
  - Main fails: requeue the Job unrecorded, mark the role `launchFailed`, gate it.
  - Multi fails: the Job runs with `multi: null`, as today.
  - Each process's `info`/`exit` listeners are a closure over **its own Run and role**. `onInfo` no longer reads `this.run`, so lines still in the pipe after SIGSTOP land on the right Run.
- `Run` gains:
  - `main`/`multi` Engine handles;
  - `done: Promise` (both copies settled);
  - `activeMs` and `sliceStart`;
  - `paused: boolean`.
- A process exits on its own when its Job ends: `quit()` after `done`.

**Loop**

- `work()`: `job = queue.next(maxPass)`.
  - If `started.get(key)` exists, `resume()` both processes, else start a new Run.
  - Then `await Promise.race([run.done, run.pauseSignal])`.
- `run.done` settles through `finish(run)`, whether the Run is running or paused. A paused Run can finish too: its `bestmove` was in the pipe, or its multi copy ended earlier.
  - `finish` takes the Job out of the Queue if it is paused there (new `Queue.take(boardId, ply)`) and records it.
  - A paused process that crashes → `take` + `crashed()`, with the counts as today.
- Recording: pull the outcome logic of `runJob` out into `record(run, e, stop, reason)`. Finish, drop and pause-provisional all share it.
- Timing: `elapsed` = `activeMs`. `jobDuration`, `samples` and `jobNps` use active time; nps = nodes ÷ active ms, because Berserk's `nps` counts wall time. On resume, `startedAt = now − activeMs` for `publishSearch`.

**Pause vs kill**

- `wake()`: `queue.preempt()` returns `stale`, `backfill` or `upgrade` as today.
  - `upgrade` because `run.job.pass > maxPass` (a Pass turned off) → **kill** (drop, keep-if-deeper as today).
  - Otherwise → **pause**:
    - SIGSTOP both processes, and add the slice to `activeMs`;
    - `queue.requeue(job)` (`place()` already moves a stale ply to backfill);
    - a Pass 0 Job → Provisional eval from `run.main.lines` / `run.multi.lines` (new `evalOfLines` in `src/pv.ts`, beside `toEval`), under the same replace rule;
    - `pauses.inc({reason})`, and `noteEviction` with `action: 'paused'`.
- **Invariant:** a paused Job stays in the Queue. `started: Map<key, Run>` holds its processes. `reap()` runs after every Queue change (`wake`, `onMoves`, `setTracked`, `setPasses`, `startRound`, `removeEvent`). It kills a paused Run when any of these holds:
  - its key is no longer queued (`queue.position(...) === null`: correction, untrack, `repass` → null);
  - its queued Pass differs from the Run's;
  - its epoch ≠ `rs.epoch(boardId)`.
    `enqueue()` needs no change: a paused Job is in the Queue.
- `halt(how, tourId?)`:
  - also `kill()`s every paused Run, or only that Event's for `startRound`/`removeEvent`;
  - `setEngine` → requeue them as `interrupted`;
  - `stop()` → drop.

**Pool cap**

- `shared/passes.ts`: `PROCESS_MB = 49` and `POOL_MB = 2048`. `pairMb(pass, multi)` = Σ (49 + `PASS_HASH_MB[pass]`).
- `SchedulerOpts.poolMb` for tests.
- Before starting a new Run, while `used + need > poolMb` and some Run is paused: drop the paused Run with the least `main.nodes`.
  - Set `stop = 'pool'` and kill it. `record` gets the `evalOfLines` result, with keep-if-deeper / Provisional as for today's evictions.
  - `markStarted(false)`: the Job stays queued and restarts from scratch.
  - Reason `pool`.
- A running Run is never dropped for room.

**Metrics / status / web**

- `shared/queue.ts`: `Eviction` gains `'pool'`. `EvictedJob` gains `action: 'paused' | 'dropped'`.
- `src/metrics.ts`:
  - `kibitzer_evictions_total{reason}` now counts drops only;
  - new `kibitzer_pauses_total{reason}`;
  - gauges `kibitzer_jobs_paused{pass}`, `kibitzer_engine_processes{role}` and `kibitzer_engine_pool_mb` (estimated);
  - `kibitzer_engine_state{role}`: `up` unless the role is gated or its launch failed.
- `AdminStatus`:
  - `paused: { job, nodes, budget }[]`;
  - `pool: { usedMb, capMb }`;
  - `engineRunning` = `copyState('main') === 'up'`;
  - `engines` (the Clear Hash button) = the running Run's processes.
- `StatusPanel.svelte`:
  - a paused-Jobs list and pool use;
  - "Recent evictions" becomes "Recent pauses and drops", with `REASON.pool`.

**Untouched:** `DeepScheduler` (ADR 0002: no pause for deep), `nextPass`, and the Queue order apart from `started`.

## PRs (stack; each passes `npm run lint && npm run check && npm test && npm run build`)

1. `feat(engine): pause() and resume()`:
   - Engine pause/resume, and quit/stop on a paused process;
   - tick-based fake `go nodes`;
   - `test/engine` cases;
   - add `docs/plans/pause-resume.md` (this plan).
2. `feat(scheduler): Jobs own their processes; preemption pauses`:
   - `Job.started` order, `Queue.take`, `markStarted`;
   - per-Job pair, Run map, loop, `finish`/`record`, `reap`, the kill paths, a crash while paused;
   - `activeMs`, routing of `onInfo`;
   - Provisional on pause, `evalOfLines`, `Queue.take`;
   - rework `test/scheduler.test.ts` where it assumes one long-lived pair (launch counts, `setoption` counts on relaunch).
3. `feat(scheduler): pool cap and least-work drop`: `POOL_MB`, `poolMb` opt, the drop rule, reason `pool`.
4. `feat(metrics,web)`: the pause counter, the gauges, the `AdminStatus` fields and the StatusPanel.
5. `docs`:
   - AGENTS.md summary ("two copies … one shared Queue" → a pair per started Job, preemption pauses) and the Navigation row;
   - README;
   - `docs/deploy.md` (metric list, pool memory, ~2 GB);
   - `docs/plans/search-passes.md` As built note;
   - ADR 0001 status and open questions resolved (`~/documents/lichess-kibitzer/search-budgets/adr/`).

## Verification

- Engine tests (PR 1):
  - a `go nodes` search paused for 300 ms ends with nodes ≥ budget and a wall time ≥ budget/nps + 300 ms;
  - `stop` and `quit` sent while paused take effect after SIGCONT (quit well under 1 s);
  - `kill` while paused.
- Queue tests:
  - a started Job goes before a fresh one of the same (Pass, tier), and never ahead of a lower Pass or tier;
  - a replayed burst (8 Boards, a move about every 2 s, a Pass 1 Job running) keeps at most one paused Job per (Pass, tier).
- Scheduler tests (fake-uci, `now`/`after` injected):
  - N Jobs complete and `copyRestarts` stays 0, with no backoff delay between Jobs;
  - the same ply reaped or dropped for the pool 3 times is not dead-lettered. A pool-dropped Job is still at `queue.position()`;
  - a running Pass 1 Job paused by a new live position resumes on the same process. The log has one `go nodes <budget1>` for that ply, and its eval is Complete with `nodes = budget`;
  - stale → Provisional at once, then Complete after the resume;
  - a correction, an untrack, `removeEvent` or `startRound` kills that Board's or Event's paused processes. Count the pids still alive;
  - Pass 1 turned off → the running Pass 1 Job is killed, not paused;
  - SIGKILL a paused pid → crash counted, Job requeued;
  - a `bestmove` that arrives while paused → recorded;
  - `setEngine` and `stop` with paused Runs finish in under 1 s;
  - the recorded duration leaves out paused time;
  - pool (PR 3): a small `poolMb` drops the paused Job with the least work, and the running one is never dropped.
- `test/e2e.test.ts` passes unchanged.
- `npm run demo -- --events 2`: the StatusPanel shows paused Jobs and pool use. `ps -o stat` shows `T` for paused fake processes.
- Before PR 4: check the Grafana dashboard `lichess-kibitzer` for queries that use the metrics whose meaning changes, and update the panels:
  - `kibitzer_evictions_total`: drops only;
  - `kibitzer_engine_restarts_total` and `kibitzer_engine_state`: crashes and gates only;
  - `kibitzer_job_duration_seconds` and `kibitzer_job_nps`: active time.
- After deploy:
  - `kibitzer_pauses_total` rises and `kibitzer_evictions_total` stays near 0;
  - `kibitzer_jobs_paused` stays at or below one per (Pass, tier), as in the burst test;
  - host RSS stays under 4 GiB with deep running;
  - Pass 2 `kibitzer_job_duration_seconds` is close to the unpaused value;
  - `kibitzer_queue_pass_depth{pass="1"}` during play (the ADR's starvation recheck).

## Unresolved questions

- Spawn time was measured on `coder` with a warm page cache (3.3 ms). Production starts colder; this is assumed to be still ≪ 1.2 s. If the first live Round shows otherwise, add reuse of idle processes then.
- `engines` / Clear Hash: with `ucinewgame` before every search, the button no longer does anything. Keep it pointed at the running Run's processes (assumed), or remove it?
- The 49 MB per-process figure comes from the ADR's Hash 16 measurement on `coder`. `kibitzer_engine_pool_mb` is an estimate, not RSS.

## As built

How the stack differs from the plan above.

- **Spares.** A finished Job's process becomes its copy's spare, one per copy, and the next Job starts on it. The plan
  said no reuse: Berserk starts in 3.3 ms. The fake engine takes about 82 ms to start, against 5 ms test Jobs, so
  spawning a pair per Job made the e2e tests time out. Each search still starts with `ucinewgame`, and a spare is
  quit on a config change, at Idle and at shutdown. Spares are not counted in the pool.
- **A Job whose Pass is turned off is stopped with `stop`, not killed.** It is recorded as before (keep-if-deeper).
  A pool drop also uses `stop` (it resumes the paused process for the few ms its search takes to end), so both reuse
  the existing recording path. `evalOfLines` is used only for the Provisional eval at a pause.
- **`setEngine` launches each copy once to check the config**, then quits it. Jobs launch their own processes later.
- **Shutdown and config changes wait for every process to exit**: killed Runs, spares and quitting processes.
- `Scheduler.engine` / `engines` are the running Job's processes (null / empty between Jobs). `copyState` is `up`
  unless a crash backoff is pending or the last launch failed.
- **Load.** The burst test uses the ADR's measured load (a new position about every 18 s across 8 Boards, random
  arrivals): at most 3-4 Jobs are paused, and none about 90% of the time. A simulation at twice that load paused up to
  17, and at three times the Queue no longer keeps up, so the pool cap matters only under overload. The plan's
  "one per (Pass, tier)" did not hold with random arrivals.
- The Grafana dashboard `lichess-kibitzer` was not changed. Its eviction panels ("Evictions / min by reason",
  "Eviction share of recorded Jobs", "Evictions / day by reason") now show lost work only; pauses need
  `kibitzer_pauses_total`.

Known gaps:

- `kibitzer_engine_pool_mb` is an estimate (49 MB + Hash per process), not RSS, and leaves out the spares.
- A pause right after a Job starts can come before its first info line: then there is no Provisional eval.
- Clear Hash (Admin) goes to the running Job's processes only; with `ucinewgame` before every search it changes
  nothing.
