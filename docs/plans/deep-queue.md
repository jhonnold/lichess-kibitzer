# Plan: deep analysis as its own queue (ADR 0002), stacked PRs

## Context

Search-budgets ADR 0002 (deep analysis is its own queue: finished games, in reverse, 100M soft nodes, 512 MB). Today deep = Pass 3 inside the live `Queue` (deep map, `DEEP_PASS`, `maxPass` gate). It runs on the live engine pair, only when nothing is live, and in ascending ply order.

Goal:

- Deep runs on its own 2 engine processes (main MultiPV 1, multi MultiPV N) at the same time as live analysis.
- Finished games only, last ply → ply 0, `ucinewgame` once per Board run, 100M soft nodes, Hash 512.
- Stop = kill both deep processes. The Admin picks restart or resume.

Host is already 6 vCPU. RAM stays 4 GiB. No code needs to change for the host; it only goes in docs. The plan lands as `docs/plans/deep-queue.md`.

## Design

**Constants (`shared/passes.ts`)**

- `PASS_NODES` = `[1M, 10M]`, `PASS_HASH_MB` = `[8, 64]`. Add `DEEP_NODES = 100M` and `DEEP_HASH_MB = 512`.
- Drop `DEEP_PASS` and `maxPass`. `nextPass` loops over every live Pass.
- `PassesOn` = `[true, boolean]`. `DEFAULT_PASSES`, `passesOf`, `PUT /passes` `{ on: [Pass 2] }`. Admin form loses the "Pass 3 (deep)" row.
- `src/store.ts`: state v7. Migrate v6 by slicing `passes` to 2. The older-version chains go through it too.

**Queue / Scheduler lose deep**

- `shared/queue.ts`: drop `deepJobs`, `deepCrashes`, `addDeep`, `requeueDeep`, `crashedDeep`, `cancelDeep`, `deep()`, and the deep branches in `next`, `preempt` and `passCounts`. Drop `Job.deep` and `Job.roundId`.
- `src/scheduler.ts`:
  - Drop `requestDeep`, `cancelDeep`, `runDeep`, `opening`, `deepTarget`, `deepBoard`, `wants`, `haltDeep`, `endDeep`, `restoreDeep`, `deepHeld`, `liveEvent`, and the `affected` deep cases in `startRound` and `removeEvent`.
  - `maxPass` = the last Pass that is on.
  - `someWork` = some Event has a Round. Live engines no longer run for deep work.
  - `setEngine` also calls `deep.setEngine`, through a hook passed in at boot.

**`src/deep.ts`: `DeepScheduler`** (new; reuses `toEval`, `pvToSan`/`toScore`, `copyOptions`, the `Copy` backoff pattern, `site.archive`/`EvalTarget`, `site.deep*`)

- Deep multi is fixed at MultiPV 5, whatever the Lines setting: `DEEP_MULTI_PV = 5` in `shared/engine-config.ts`, launched with `copyOptions({ ...cfg, multiPv: DEEP_MULTI_PV }, role)`.
- Its own `Copy` per role and its own `serial`. Engines are launched while `site.deep` is non-empty and quit when it is empty.
- One active request at a time, FIFO (`site.deep` order).
- **Lanes:** main and multi each walk the request's plies in descending order on their own engine.
  - Each sends `newGame: true` only on its first search of the run. Every search uses `{ nodes: deepNodes }` with `hashMb: DEEP_HASH_MB`.
  - Barrier: a lane that has finished the Board waits until the other has too. Only then does the next request start.
- **One write per ply:** the first half to finish is held in memory, `held: Map<ply, {main?, multi?}>`.
  - When both halves are in: `toEval(main, ply, fen, 'complete', multi)` with `nodes: DEEP_NODES` goes to the target re-resolved at write time (`RoundState` if the Round is current, else `ArchiveRounds`; same rules as today's `deepTarget`). Then `site.deepDone`.
  - Multi gives up on a ply (MAX_CRASHES) → main is recorded with `multi: null`.
  - Main gives up → the ply is dropped, as today.
- **Epoch refusal** (correction, or a Round swap/release): the ply goes back into both lanes. The halves are not reused. Live `startRound`/`removeEvent` need no coordination with deep.
- **Persisted `DeepRequest.left`:** descending, and a ply leaves it only once written.
  - On boot, resume with the left plies sorted descending and a cold table: "next unsearched ply", lossy.
  - Held halves are lost on a crash. That is accepted.
- **`request(tourId, roundId, boardId, mode)`:**
  - Refused (`'live board'`) when the Board is in its Event's Current Round and `result === '*'`.
  - `restart`: every ply, ply 0 included, minus a final position with no legal moves.
  - `resume`: only plies whose `nodesOf(eval) < DEEP_NODES`, so nothing new has to be persisted after a Stop. Nothing left → `'nothing left'`.
  - A repeat request replaces the old one.
- **`cancel(boardId)`:** the active request → `engine.kill()` both processes, clear the run and the held halves, `site.cancelDeep`, then relaunch for the next request if there is one. A waiting request is just removed.
- `src/engine/engine.ts`: add `kill()` (immediate SIGKILL, resolves on exit).
- Ply 0 is included. The start position gets a deep search too.

**Wire: a deep search channel**

- `shared/types.ts`:
  - `DeepLane = { ply, depth, nps, nodes, budget, startedAt, lines }`.
  - `DeepSearch = { boardId, main: DeepLane | null, multi: DeepLane | null }`.
  - `Snapshot.deepSearch` and SSE `{ type: 'deep-search', deep }`.
- `SiteState.setDeepSearch` emits site-wide, like `setQueue`. `shared/live.ts` reducer case.
- `shared/deep.ts` (pure):
  - `deepSearchAt(deep, boardId, ply): SearchInfo | null` merges the lanes searching that ply.
  - `deepDoneCount(board)`.
  - `deepAction(board, req, current)` → `'start' | 'resume+restart' | 'again' | 'stop' | null` (null for a live Board).
- `shared/archive.ts` `withDeep` reads `live.deepSearch` instead of `pass === DEEP_PASS`.

**Routes / status**

- `POST /deep` takes `{ tourId, roundId, boardId, mode?: 'restart' | 'resume' }` (default restart). The 409 cases are `'live board'` and `'nothing left'`.
- `DELETE /deep/:boardId` → `deep.cancel`.
- `AdminStatus`:
  - drop `deepHeld`;
  - `running` is the live Job only;
  - add `deepLanes: { main: ply | null, multi: ply | null }` and `deepEngines: { main, multi }` (EngineState).
  - `timing[2]` comes from the DeepScheduler's samples (per ply, main lane).

**Metrics (`src/metrics.ts`)**

- Engine gauges and restarts get roles `deep_main`/`deep_multi`. The dashboard's `role="main"` panels stay live-only; checked in the Grafana dashboard `lichess-kibitzer`, where no query filters `pass="2"`.
- Deep Jobs keep `pass="2"`, `tier="backfill"`.
- `jobDuration`: add 200 s and 400 s buckets (a ply is ~66 s, up to 2.5×).

**Web**

- Viewer: `search = deepSearchAt(snap.deepSearch, game.id, evalPly) ?? snap.search` feeds the panel, bar and graph.
- Deep buttons from `deepAction`: "Deep analysis", "Resume deep" and "Restart deep", "Deep again", "Stop deep". They are hidden on a live Board.
- StatusPanel: the deep section shows each lane's ply and the deep engine states. Drop the "held" text and `running.deep`.
- Admin copy: no Pass 3 toggle.
- Demo: `deepNodes` option (small), next to `passNodes`.

## PRs (stack; each passes `npm run lint && npm run check && npm test && npm run build`)

1. `feat(engine): kill()`, plus `shared/deep.ts` helpers with tests. Add `docs/plans/deep-queue.md`.
2. `feat(deep): own scheduler and engines`:
   - `src/deep.ts`;
   - Queue/Scheduler lose deep;
   - routes (mode, refusal, kill on Stop);
   - deep-search wire and `withDeep`;
   - metrics roles and buckets;
   - status shape.
     Deep tests move from `test/scheduler.test.ts` and `test/queue.test.ts` to `test/deep.test.ts`.
3. `feat(passes): two live Passes`: `PassesOn` pair, state v7 migration, `PUT /passes`, Admin form.
4. `feat(web)`: Viewer deep search display and buttons, StatusPanel lanes and engines.
5. `docs`:
   - AGENTS.md summary and Navigation (`src/deep.ts`);
   - README;
   - `docs/deploy.md` (6 vCPU, 4 GiB, ~1.1 GB deep pair, new roles);
   - `docs/plans/deep-analysis.md` As built note;
   - the superseded points in `~/documents/lichess-kibitzer/deep-analysis/GLOSSARY.md`.

## Verification

- `test/deep.test.ts` (fake-uci, `after`/`now` injected):
  - plies searched in descending order;
  - `ucinewgame` only on each lane's first search;
  - Hash 512 and `go nodes`;
  - deep multi at MultiPV 5 while Lines is set to something else;
  - a deep and a live Job search at the same time;
  - live-Board refusal;
  - Stop kills both and drops the run;
  - restart vs resume ply sets;
  - boot resumes from persisted `left`;
  - barrier between Boards;
  - a half held until the other lands;
  - multi give-up → `multi: null`;
  - epoch refusal → ply re-searched.
- Also: `test/store.test.ts` v6→v7; `test/queue.test.ts` and `test/scheduler.test.ts` with no deep; `test/e2e.test.ts` with a deep request on a finished Board while another Board is live.
- `npm run demo -- --events 2`, then Playwright on the Viewer:
  - a live Board has no button;
  - a finished Board streams deep lines while the live search runs;
  - Stop, then Resume.
- After deploy:
  - `kibitzer_engine_state{role=~"deep_.*"}`;
  - host memory below 4 GiB with deep running;
  - `kibitzer_job_nps` with 4 engines running;
  - one Board ≈ 1.5 h.

## Unresolved questions

- Archived Boards with result `*` (unfinished, frozen): allowed, as assumed? Only Current-Round `*` Boards are refused.
- Resume with nothing left: 409 (assumed), or treat it as restart?
- Order between requests stays FIFO (ADR assumption).

## As built

How the stack differs from the plan above.

- `Scheduler` owns the `DeepScheduler` and passes `requestDeep`, `cancelDeep`, `deep`, `deepLanes`, `setEngine`, `resume` and `stop` through to it. The routes and boot wiring are unchanged; nothing is injected at boot. Tests give the deep pair its own launcher (`deepLaunch`) and budget (`deepNodes`).
- Shared code moved: `toEval`/`toLine` to `src/pv.ts`, the per-copy restart state to `src/engine-copy.ts`.
- `deepSearched` and `deepPlies` take the deep budget (default `DEEP_NODES`), so tests can run small ones. The Viewer always uses the default. The demo runs the deep pair at the real 100M budget on a faster fake engine (about 3 s a ply), so the Viewer's Resume and Restart buttons behave as in production.
- The Admin status has `deepCopies` (state and restarts per deep copy) and `deepLanes` (the ply each lane searches).
- Deep tests stay in `test/scheduler.test.ts` (they share its harness). The pure helpers are in `test/deep.test.ts`.
- When the main lane is ahead, the Viewer shows on a ply only the multi lane's Lines until that ply's eval is written.

Known gaps:

- If the deep multi copy cannot launch at all, the run waits for it: main halves stay held, with launch backoff up to 60 s.
- Only one request runs at a time, and both lanes wait for each other at the end of a Board.
