# AGENTS.md

Lichess Kibitzer: full-screen live engine analysis of Lichess broadcast Events (several followed at once, one is the Primary Event), each followed Round by Round: the top N Boards of each Event's Round are Tracked, two copies of one UCI engine (main: MultiPV 1, the eval, accuracy and marks; multi: MultiPV N, the Lines) work through one shared Queue of Jobs together, each position of a Tracked Board searched in up to two automatic Passes (fixed Berserk node budgets: 1M nodes right away, 10M in free time; each search starts with `ucinewgame`, on its Pass's Hash; each started Job has its own pair of processes, and a Job that gives way to another is paused with SIGSTOP and resumed later, nothing lost, within a 2048 MB pool), Viewers step a Cursor through the game, and finished Rounds stay in an Archive. Every Board is recorded and shown; Tracked only means analysed automatically. Adding an Event imports its past Rounds (no analysis), and an Admin can request deep analysis of any finished Board, current or archived: its own two engine processes (main MultiPV 1, multi MultiPV 5) search every position, last one first, at 100M nodes on Hash 512 with one `ucinewgame` per Board, alongside live analysis; Stop kills both, and a new request restarts or resumes. Plan: [docs/plans/live-analysis.md](./docs/plans/live-analysis.md). v2 plan: [docs/plans/v2.md](./docs/plans/v2.md). Multi-Event plan: [docs/plans/multi-event.md](./docs/plans/multi-event.md). Search Passes plan: [docs/plans/search-passes.md](./docs/plans/search-passes.md). Deep analysis plan: [docs/plans/deep-analysis.md](./docs/plans/deep-analysis.md). Deep queue plan: [docs/plans/deep-queue.md](./docs/plans/deep-queue.md). Pause-resume plan: [docs/plans/pause-resume.md](./docs/plans/pause-resume.md).

## Commands

```bash
npm install && npm run build    # Install + compile (prebuild runs vite build)
npm run dev-server              # Backend (nodemon, auto-restart on src/ changes)
npm run dev-public              # Frontend (vite build --watch → build/public)
npm run start                   # Production build (port 8080, or $PORT)
npm run lint                    # ESLint + fix (src, shared, test, web)
npm run check                   # svelte-check (web/)
npm run format                  # Prettier
npm test                        # Vitest (test/)
```

Gate before commit: `npm run lint && npm run check && npm test && npm run build`

## Key Conventions

- **ESM**: use `.js` extensions in backend imports (`import foo from './foo.js'`)
- **web/** imports: no file extension; `$lib/…` and `$shared/…` aliases
- **TypeScript**: strict mode, ESNext target
- **Tests**: `test/**/*.test.ts` run by Vitest, not compiled by tsc; covered by ESLint and Vitest only
- **Formatting**: Prettier (120 width, single quotes, trailing commas)
- **Svelte**: Svelte 5 runes; hash router (`#/admin`), no SvelteKit
- **Node `^20.19.0 || >=22.12.0`**, npm
- **Commits**: conventional commits

## Navigation

| Need | Path |
|------|------|
| Entry point, server setup | `src/main.ts`, `src/app.ts` |
| HTTP routes (SSE `/api/events`, `/api/admin/*`), boot wiring | `src/routes/`, `src/app.ts` (createApp), `src/server.ts` (startServer) |
| Top-level test (replay source + fake engine, several Boards, over SSE) | `test/e2e.test.ts` |
| Frontend entry, router | `web/src/main.ts`, `web/src/App.svelte` |
| App shell and navigation (top bar with "Live now" menu ≥700px, Event header with Round picker, Overview / Game tabs and the games row; phone <700px: phone bar with the Round sheet and ⋯ menu, tab bar Events · Overview · Game; breakpoints 1100 / 700) | `web/src/App.svelte`, `web/src/components/NavBar.svelte`, `web/src/components/EventHeader.svelte`, `web/src/components/RoundPicker.svelte`, `web/src/components/RoundList.svelte`, `web/src/components/PhoneBar.svelte`, `web/src/components/BottomSheet.svelte`, `web/src/components/TabBar.svelte`, `navLinks` in `shared/route.ts` |
| Pages | `web/src/pages/` (Viewer, Overview, Admin, Events) |
| Events page (home: followed Events with their first games, past Events), "Live now" menu, Round picker options, prev/next game | `web/src/pages/Events.svelte`, `shared/events.ts` (`homeGroups`, `liveMenu`, `roundOptions`, `prevNextGame`), `EventSummary.top` built in `src/site-state.ts` |
| Viewer preferences (flip, arrows; header buttons and `f` / `a`) | `web/src/lib/prefs.svelte.ts` |
| Viewer SSE state (pure reducer, EventSource store) | `shared/live.ts`, `web/src/lib/live.svelte.ts` |
| Viewer pure helpers (replay/PV end, legal dests, ticking clocks, Lichess link); eval graph (pawn scale, series, ticks, readout) | `shared/viewer.ts`, `shared/graph.ts`, `web/src/components/EvalGraph.svelte` |
| Material difference | `shared/material.ts` |
| Engine arrows (best/good/inaccuracy, no labels; eval tags per square with `?arrows=evals`) | `shared/arrows.ts`, `web/src/components/Board.svelte` |
| Round overview (tile view-model, page, tile) | `shared/overview.ts`, `web/src/pages/Overview.svelte`, `web/src/components/BoardTile.svelte` |
| Cursor (step/jump/own moves/follow-live, pure) | `shared/cursor.ts` |
| Archive (index + Round routes, store listing; past Round and index client stores, shared types) | `src/routes/archive.ts`, `src/store.ts`, `shared/archive.ts`, `web/src/lib/archive.svelte.ts` |
| Viewer components, tokens | `web/src/components/`, `web/src/styles/tokens.css` |
| Admin page (API helper, UCI options form helpers), per-Event section | `web/src/pages/Admin.svelte`, `web/src/components/AdminEvent.svelte`, `web/src/lib/admin-api.ts`, `shared/engine-form.ts` |
| Shared pure logic (accuracy, marks) | `shared/` |
| Job queue (two tiers, started Jobs first, Dead-letter queue) | `shared/queue.ts` |
| UCI engine (pause/resume: SIGSTOP/SIGCONT) | `src/engine/` (parser, Engine), `test/fixtures/fake-uci.mjs` |
| Lichess API | `src/lichess/api.ts` |
| Lichess stream | `src/lichess/stream.ts` |
| Site (add/remove/primary Events, one Follower each) | `src/site.ts` |
| Feed (per-Event Job source for the Scheduler) | `src/feed.ts` |
| Site state (settings, Primary, one RoundState per Event), persistence, wire types | `src/site-state.ts`, `src/round-state.ts`, `src/store.ts`, `shared/types.ts` |
| Prometheus metrics (`GET /api/admin/metrics`, basic auth; list in `docs/deploy.md`) | `src/metrics.ts`, HTTP middleware in `src/app.ts`, build sha `scripts/rev.mjs` |
| Admin status timing (Job duration spread) and panel | `shared/timing.ts`, `web/src/components/StatusPanel.svelte` |
| Opening name (PGN tags, explorer fallback) | `src/opening.ts`, `src/lichess/api.ts` (`fetchOpening`) |
| Orchestrator (Queue + paired Jobs on both engine copies over RoundState; per-Job processes, pause/resume, reap, spares, pool cap and least-work drop); derived accuracy/marks, `multiOf` | `src/scheduler.ts`, `src/round-state.ts`, `src/pv.ts` (`evalOfLines`), `shared/analysis.ts`, `shared/passes.ts` (`POOL_MB`, `processMb`) |
| Engine config (reserved options, Lines MultiPV, legacy migration, launch order: Threads 1, SoftNodes) | `shared/engine-config.ts` |
| Event following (one Follower per Event: poll, Round rollover) | `src/follower.ts`, `shared/rollover.ts` |
| Event cards, default topN (8 ÷ Events) | `shared/events.ts` |
| Search Passes (node budgets and Hash per Pass, deep budget, next automatic Pass of a position, on/off; Queue orders by Pass) | `shared/passes.ts`, `shared/queue.ts`, `src/scheduler.ts` |
| Past Round import (Round PGN, import chain, rollover of a new Event) | `src/follower.ts`, `src/round-import.ts`, `src/lichess/api.ts` (`fetchRoundPgn`), `src/lichess/stream.ts` (`parsePgn`), `shared/rollover.ts` |
| Deep analysis (own engine pair and lanes, requests, restart/resume, archived Rounds held in memory, deep-search SSE, routes, Viewer buttons, Archive refetch) | `src/deep.ts` (`DeepScheduler`), `shared/deep.ts`, `src/scheduler.ts` (`requestDeep`, `cancelDeep`), `src/engine-copy.ts`, `src/archive-rounds.ts`, `src/site-state.ts`, `src/routes/admin.ts`, `web/src/lib/admin.svelte.ts`, `shared/archive.ts` (`deepInRound`, `withDeep`) |
| Job time benchmark (time-based, historical) | `scripts/bench-jobtime.mjs`, `docs/jobtime.md` |
| Demo server (`npm run demo`; fake engine, synthesized Round, `--events N` for several; flags in file header) | `scripts/demo.ts` |
| Hash router (routes, `#/e/<tourId>/…` and `#/e/T/r/R/…` forms, `#/archive/…` redirects, deep links to a move, streaming layout params); tab titles | `shared/route.ts`, `shared/title.ts` |
| Tests | `test/` |
| Build config | `vite.config.ts`, `vitest.config.ts`, `tsconfig.backend.json`, `web/svelte.config.js`, `web/tsconfig.json` |
| Lint / format | `eslint.config.js`, `.prettierrc`, `.editorconfig` |
| CI | `.github/workflows/nodejs.yml` |
