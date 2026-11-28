import { Chess } from 'chess.js';
import { copyOptions } from '../shared/engine-config.js';
import { noLegalMoves, type DeepMode } from '../shared/deep.js';
import { nextPass, nodesOf, PASS_HASH_MB, PASS_NODES, type PassNodes } from '../shared/passes.js';
import { Queue, type EvictedJob, type Eviction, type Job } from '../shared/queue.js';
import { passTimings, type JobSample, type JobTiming } from '../shared/timing.js';
import type * as T from '../shared/types.js';
import { DeepScheduler, type DeepLanes, type DeepProgress, type DeepResult } from './deep.js';
import { newCopy, RESTART_MAX_MS, RESTART_MIN_MS, timeout, type Copy, type EngineState } from './engine-copy.js';
import { Engine, type SearchResult } from './engine/engine.js';
import type { UciInfo } from './engine/uci-parser.js';
import type { RoundInfo } from './lichess/api.js';
import type { SourceFactory } from './lichess/stream.js';
import { evictions, jobDepth, jobDuration, jobNps, jobs } from './metrics.js';
import { Feed } from './feed.js';
import type { OpeningFetch } from './opening.js';
import { toEval, toLine } from './pv.js';
import type { RoundState } from './round-state.js';
import type { SiteState } from './site-state.js';

export { RESTART_MAX_MS, RESTART_MIN_MS, toEval, type DeepLanes, type DeepProgress, type DeepResult, type EngineState };

export const TIMING_WINDOW = 200;
export const EVICTIONS_KEPT = 10;
export const ROLES: readonly T.EngineRole[] = ['main', 'multi'];

/** An engine copy as the metrics and Admin status name it: the live pair, or the deep pair. */
export type CopyRole = T.EngineRole | 'deep_main' | 'deep_multi';
export const COPY_ROLES: readonly CopyRole[] = ['main', 'multi', 'deep_main', 'deep_multi'];

export interface SchedulerOpts {
  defaultEngine: T.EngineConfig; // used while state.settings.engine is null
  launch?: (cfg: T.EngineConfig, role: T.EngineRole) => Promise<Engine>; // default Engine.start(cfg.path); tests: fake
  source?: SourceFactory; // default lichessSource
  now?: () => number; // default Date.now
  after?: (ms: number, fn: () => void) => () => void; // restart backoff; default setTimeout(unref) → cancel; tests inject
  passNodes?: PassNodes; // node budget of each Pass; default PASS_NODES (tests and the demo: small ones)
  deepNodes?: number; // deep analysis node budget per ply; default DEEP_NODES (tests and the demo: small)
  deepLaunch?: (cfg: T.EngineConfig, role: T.EngineRole) => Promise<Engine>; // the deep pair; default `launch`
  fetchOpening?: OpeningFetch; // masters explorer for untagged Boards; undefined = no fallback (tests, demo)
}

/** One copy's output so far: lines by multipv - 1. */
interface Half {
  lines: T.PvLine[];
  nps: number | null;
  nodes: number | null;
}

/** The Job being searched, by both copies (multi null: it was down when the Job started), each on its own node budget.
 *  stop = why it was told to stop (null = it ran its full budget); evicted = why, for 'preempt'. */
interface Run {
  job: Job;
  epoch: number;
  fen: string;
  budget: number; // the Job's node budget, on each copy
  engine: string; // the main copy's name
  main: Half;
  multi: Half | null;
  startedAt: number;
  stop: null | 'preempt' | 'restart' | 'drop';
  evicted: Eviction | null;
}

const play = (chess: Chess, uci: string) =>
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

/**
 * Drives the Current Round: every Board's moves are recorded from the source; Tracked boards get Jobs from the Queue,
 * run one at a time as `go nodes` searches (SoftNodes, a fresh `ucinewgame` and the Pass's Hash) on both copies at once,
 * each copy on its own budget. Each position is searched once per Pass (shared/passes.ts): Pass 0 first, Pass 1 in the
 * free time. The main copy decides the Job's outcome; the multi copy only adds Lines, and the Queue runs without it
 * while it is down. Deep analysis runs alongside on its own engine pair (DeepScheduler, src/deep.ts). Public methods
 * are serialised; the search loop and the source/engine handlers run outside that and stay synchronous apart from the
 * single `engine.search` await.
 */
export class Scheduler {
  private readonly queue = new Queue();
  private readonly feeds = new Map<string, Feed>();
  private readonly copies: Record<T.EngineRole, Copy> = { main: newCopy(), multi: newCopy() };
  private run: Run | null = null;
  private loop: Promise<void> = Promise.resolve();
  private busy = false;
  private halting = false;
  private ops: Promise<unknown> = Promise.resolve();
  private wanted = false; // some Event has a Round and stop() was not called: keep engines running
  private samples: JobSample[] = []; // the last TIMING_WINDOW recorded Jobs of each Pass; resets on boot, not on a Round swap
  private evicted: EvictedJob[] = []; // the last EVICTIONS_KEPT evictions, newest first; resets on boot

  /** Deep analysis: its own queue and engine pair (search-budgets ADR 0002). */
  private readonly deepPool: DeepScheduler;

  constructor(
    private readonly site: SiteState,
    private readonly opts: SchedulerOpts,
  ) {
    this.deepPool = new DeepScheduler(site, {
      defaultEngine: opts.defaultEngine,
      launch: opts.deepLaunch ?? opts.launch,
      after: opts.after,
      now: opts.now,
      nodes: opts.deepNodes,
      onProgress: () => this.publishQueue(),
    });
  }

  /** The main copy. Null before the first Round, after stop() or after an exit. */
  get engine(): Engine | null {
    return this.copies.main.engine;
  }

  /** The copies that are up. */
  get engines(): Engine[] {
    return ROLES.flatMap((r) => this.copies[r].engine ?? []);
  }

  /** Jobs run only while the main copy is up. deep_*: the deep pair. */
  copyState(role: CopyRole): EngineState {
    if (role === 'deep_main' || role === 'deep_multi')
      return this.deepPool.copyState(role === 'deep_main' ? 'main' : 'multi');
    const c = this.copies[role];
    if (!this.wanted) return null;
    return c.engine && !c.cancelRestart && !c.launchFailed ? 'up' : 'restarting';
  }

  /** Relaunches of that copy scheduled since process start. */
  copyRestarts(role: CopyRole): number {
    if (role === 'deep_main' || role === 'deep_multi')
      return this.deepPool.copyRestarts(role === 'deep_main' ? 'main' : 'multi');
    return this.copies[role].restarts;
  }

  /** Node budget of each Pass (index = Pass). */
  get passNodes(): PassNodes {
    return this.opts.passNodes ?? PASS_NODES;
  }

  /** nextPass at the current Passes and budgets. */
  private nextPass(e: T.Eval | null | undefined, ply: number): number | null {
    return nextPass(e, ply, this.site.settings.passes, this.passNodes);
  }

  /** Job time and depth over the last TIMING_WINDOW Jobs of each Pass (index = Pass); index 2: deep analysis plies. */
  get timing(): JobTiming[] {
    return passTimings([...this.samples, ...this.deepPool.timing]);
  }

  /** The last EVICTIONS_KEPT evictions, newest first (copies). */
  get evictions(): EvictedJob[] {
    return this.evicted.map((e) => ({ ...e }));
  }

  /** Waiting Jobs per Pass (index = Pass). */
  get passCounts(): number[] {
    return this.queue.passCounts();
  }

  /** Copy of the Job being searched. */
  get running(): Job | null {
    return this.run && { ...this.run.job };
  }

  /** The deep requests, oldest first, with their progress. */
  get deep(): DeepProgress[] {
    return this.deepPool.progress;
  }

  /** Deep analysis node budget per ply. */
  get deepNodes(): number {
    return this.deepPool.nodes;
  }

  /** The ply each deep lane searches now. */
  get deepLanes(): DeepLanes {
    return this.deepPool.lanes;
  }

  /** Replace that Event's Current Round (also its first one): drop its running Job and Queue entries, follow the new
   *  Round's source. Other Events are untouched. existing = that Round's file: continue it, never wipe it; when
   *  ArchiveRounds holds the Round (deep analysis), its copy is newer and opened instead. Deep analysis goes on: its
   *  writes find the Round where it is now (src/deep.ts). */
  startRound(tourId: string, r: RoundInfo, startsAt: number | null, existing: T.Round | null = null): Promise<void> {
    return this.serial(async () => {
      const rs = this.site.event(tourId);
      if (!rs) return;
      this.feeds.get(tourId)?.stop();
      if (this.run?.job.tourId === tourId) await this.halt('drop');
      existing = (await this.site.release(tourId, r.id)) ?? existing;
      if (this.site.event(tourId) !== rs) return; // removed during the halt
      this.queue.removeEvent(tourId);
      this.publishQueue(); // before the new Round's snapshot, which carries the Queue
      if (existing) rs.openRound(existing);
      else rs.startRound(r, startsAt);
      let feed = this.feeds.get(tourId);
      if (feed?.state !== rs) this.feeds.set(tourId, (feed = this.newFeed(rs)));
      feed.start(r.id);
      this.enqueueTracked(rs);
      this.wake();
      await this.wantEngines();
      this.kick();
    });
  }

  /** The Event is being removed: stop its Feed, drop its Job and Queue entries, remove it from the site. Its deep
   *  requests stay (its Current Round goes to the Archive). Quit the engines when no Event has a Round. */
  removeEvent(tourId: string): Promise<void> {
    return this.serial(async () => {
      this.feeds.get(tourId)?.stop();
      this.feeds.delete(tourId);
      if (this.run?.job.tourId === tourId) await this.halt('drop');
      this.queue.removeEvent(tourId);
      this.site.removeEvent(tourId);
      this.wanted = this.someWork;
      if (!this.wanted) await this.idleEngines();
      this.publishQueue();
      this.kick();
    });
  }

  /** Applies from the next Job: waiting Jobs move to each position's next Pass, positions with a new Pass to reach are
   *  queued. null = the Queue idles. */
  setPasses(passes: T.PassesOn | null): Promise<void> {
    return this.serial(async () => {
      this.site.setPasses(passes);
      this.queue.repass((j) => {
        const b = this.site.event(j.tourId)?.board(j.boardId);
        return b ? this.nextPass(b.plies[j.ply]?.eval, j.ply) : null;
      });
      for (const rs of this.site.events) this.enqueueTracked(rs);
      this.wake();
    });
  }

  /** That Event's exact tracked set. Untracked Boards leave the Queue; newly tracked ones are queued with their
   *  earlier plies. */
  setTracked(tourId: string, boardIds: readonly string[]): Promise<void> {
    return this.serial(async () => {
      const rs = this.site.event(tourId);
      if (!rs) return;
      const boards = rs.round?.boards ?? [];
      const before = new Set(boards.filter((b) => b.tracked).map((b) => b.id));
      rs.setTracked(boardIds);
      for (const b of boards) {
        if (before.has(b.id) && !b.tracked) this.queue.removeBoard(b.id);
        else if (!before.has(b.id) && b.tracked) this.enqueue(rs, b);
      }
      this.persistDead();
      this.wake();
    });
  }

  /** Boot: follow every Event that has a Current Round: rebuild its Queue entries from its plies and follow its
   *  source again. Deep analysis goes on with its oldest request. */
  async resume(): Promise<void> {
    await this.deepPool.resume();
    return this.serial(async () => {
      let any = false;
      for (const rs of this.site.events) {
        if (!rs.round) continue;
        any = true;
        this.feeds.get(rs.event.tourId)?.stop();
        const feed = this.newFeed(rs);
        this.feeds.set(rs.event.tourId, feed);
        feed.start(rs.round.roundId);
        this.queue.restoreDead(rs.dead, rs.event.tourId); // before enqueueTracked: dead positions are not queued again
        this.enqueueTracked(rs);
      }
      if (!any) return;
      this.wake();
      this.wanted = true;
      for (const role of ROLES) await this.ensureEngine(role);
      this.kick();
    });
  }

  /** Save the config; if a Round is followed, restart both copies now (the running Job is requeued unrecorded); the deep
   *  pair too. A failed launch rejects (the first error) and that copy keeps retrying with backoff. */
  setEngine(cfg: T.EngineConfig): Promise<void> {
    return this.serial(async () => {
      this.site.setEngine(cfg);
      await this.deepPool.setEngine();
      if (!this.wanted) return;
      await this.halt('restart');
      await this.quitEngines();
      let failed: unknown = null;
      for (const role of ROLES) {
        const c = this.copies[role];
        this.cancelPendingRestart(role); // after the halt: an exit during it scheduled one too
        c.backoff = RESTART_MIN_MS;
        try {
          await this.launchEngine(role);
          c.launchFailed = false;
        } catch (err) {
          c.launchFailed = true;
          this.scheduleRestart(role);
          failed ??= err;
        }
      }
      this.wake(); // publishes the requeued Job, then kicks
      if (failed) throw failed;
    });
  }

  /** Admin: deep analysis of a finished Board of any Round, on the deep pair (src/deep.ts). */
  requestDeep(tourId: string, roundId: string, boardId: string, mode: DeepMode = 'restart'): Promise<DeepResult> {
    return this.deepPool.request(tourId, roundId, boardId, mode);
  }

  /** Admin Stop of a Board's deep analysis: its processes are killed if it runs. False: none. */
  cancelDeep(boardId: string): Promise<boolean> {
    return this.deepPool.cancel(boardId);
  }

  /** Admin: put a Dead-letter queue entry back with a fresh crash count. false = not in the Dead-letter queue. */
  requeueDead(boardId: string, ply: number): Promise<boolean> {
    return this.serialValue(async () => {
      const ok = this.queue.requeueDead(boardId, ply, this.now);
      this.persistDead();
      this.wake();
      return ok;
    });
  }

  /** Admin: drop a Dead-letter queue entry. false = not in the Dead-letter queue. */
  discardDead(boardId: string, ply: number): Promise<boolean> {
    return this.serialValue(async () => {
      const ok = this.queue.discardDead(boardId, ply);
      this.persistDead();
      return ok;
    });
  }

  /** Shutdown: drop the Job, stop every source, quit the engines (the deep pair's too), clear the Queue. */
  async stop(): Promise<void> {
    await this.deepPool.stop();
    return this.serial(async () => {
      this.wanted = false;
      for (const feed of this.feeds.values()) feed.stop();
      this.feeds.clear();
      await this.halt('drop');
      await this.idleEngines();
      this.queue.clear();
      this.publishQueue();
    });
  }

  /** Inside serial only: engines wanted from now; launch the copies that are down (a pending relaunch starts now). */
  private async wantEngines(): Promise<void> {
    this.wanted = true;
    for (const role of ROLES) {
      this.cancelPendingRestart(role);
      this.copies[role].backoff = RESTART_MIN_MS;
      if (!this.copies[role].engine) await this.ensureEngine(role);
    }
  }

  /** Inside serial only, after halt() and with no Round wanted: no restarts pending, engines quit, no search. */
  private async idleEngines(): Promise<void> {
    for (const role of ROLES) {
      this.cancelPendingRestart(role);
      Object.assign(this.copies[role], { backoff: RESTART_MIN_MS, launchFailed: false });
    }
    await this.quitEngines();
    this.site.setSearch(null, null);
  }

  private serial(op: () => Promise<void>): Promise<void> {
    return this.serialValue(op);
  }

  private serialValue<V>(op: () => Promise<V>): Promise<V> {
    const p = this.ops.then(op);
    this.ops = p.catch(() => {});
    return p;
  }

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private newFeed(rs: RoundState): Feed {
    return new Feed(rs, {
      source: this.opts.source,
      now: () => this.now,
      fetchOpening: this.opts.fetchOpening,
      onMoves: (tourId, id, kept, before) => this.onMoves(tourId, id, kept, before),
    });
  }

  private enqueueTracked(rs: RoundState): void {
    for (const b of rs.round?.boards ?? []) if (b.tracked) this.enqueue(rs, b);
  }

  private onMoves(tourId: string, boardId: string, kept: number, before: number): void {
    const rs = this.site.event(tourId);
    if (!rs) return;
    const b = rs.board(boardId);
    if (b?.tracked) {
      // A correction that does not shorten the game: forget the replaced plies first, else setLatest sees no change.
      if (kept + 1 < before && kept + 1 < b.plies.length)
        this.queue.setLatest(tourId, b.id, b.board, kept, this.now, true);
      this.enqueue(rs, b);
      this.persistDead(); // a correction that shortened the game dropped its dead plies
    }
    this.wake();
  }

  /** Persist each Event's Dead-letter queue when it differs from the saved one. */
  private persistDead(): void {
    const now = this.queue.dead();
    for (const rs of this.site.events) {
      const mine = now.filter((d) => d.tourId === rs.event.tourId);
      const saved = rs.dead;
      if (
        mine.length === saved.length &&
        mine.every((d, i) => d.boardId === saved[i].boardId && d.ply === saved[i].ply)
      )
        continue;
      rs.setDead(mine);
    }
  }

  /** Idempotent: latest ply → current tier, earlier plies with a Pass left to reach → backfill, each for its next
   *  Pass. */
  private enqueue(rs: RoundState, b: Readonly<T.Board>): void {
    const tourId = rs.event.tourId;
    const latest = b.plies.length - 1;
    const passOf = (i: number) => this.nextPass(b.plies[i].eval, i);
    const pass = noLegalMoves(b) ? null : passOf(latest);
    const running = this.run?.job; // already out of the Queue
    const runs = (i: number) => running?.boardId === b.id && running.ply === i;
    this.queue.setLatest(tourId, b.id, b.board, latest, this.now, pass === null, pass ?? 0);
    // Same latest ply (setLatest did nothing): it may have a Pass left that is not queued yet (the Passes changed).
    if (pass !== null && !runs(latest)) {
      this.queue.requeue(
        { tourId, boardId: b.id, board: b.board, ply: latest, tier: 'current', pass, since: this.now },
        this.now,
      );
    }
    const missing: number[] = [];
    for (let i = 0; i < latest; i++) if (passOf(i) !== null && !runs(i)) missing.push(i);
    this.queue.addBackfill(tourId, b.id, missing, this.now, (i) => passOf(i)!);
  }

  /** The highest Pass a Job may run at now: never one that is off (a running Job of a Pass just turned off is evicted). */
  private get maxPass(): number {
    return this.site.settings.passes?.findLastIndex((b) => b) ?? 0;
  }

  /** After every Queue change: publish it, then evict the running Job if the Queue says so, or start the loop. */
  private wake(): void {
    this.publishQueue();
    const run = this.run;
    if (!run) return this.kick();
    if (run.stop || !this.copies.main.engine) return;
    const why = this.queue.preempt(run.job, this.maxPass);
    if (!why) return;
    run.stop = 'preempt';
    run.evicted = why;
    void this.stopEngines();
  }

  private publishQueue(): void {
    this.site.setQueue({
      current: this.queue.current().map(({ boardId, ply }) => ({ boardId, ply })),
      backfill: this.queue.backfillCount(),
      deferred: this.queue.deferred().map(({ boardId, ply }) => ({ boardId, ply })),
      deep: this.deep.map(({ boardId, left, total }) => ({ boardId, left, total })),
    });
  }

  private kick(): void {
    if (this.busy || this.halting || !this.copies.main.engine || this.site.settings.passes === null) return;
    this.busy = true;
    this.loop = this.work();
  }

  private async work(): Promise<void> {
    try {
      for (;;) {
        const engine = this.copies.main.engine;
        if (this.halting || !engine || this.site.settings.passes === null) return;
        const job = this.queue.next(this.maxPass);
        if (!job) return;
        await this.runJob(engine, this.copies.multi.engine, job);
        this.site.setSearch(null, null);
      }
    } catch (err) {
      console.error('scheduler:', err);
    } finally {
      this.run = null;
      this.busy = false;
    }
  }

  /** Search the Job's position (`moves`) on both copies, each on the Job's Pass budget, as the Run in this.run until
   *  both end. r null: the main copy's search rejected (the engine died). ended/evicted: as decided when the main copy
   *  ended (an eviction while only the multi copy searches cuts its Lines short, nothing else), unless a halt (drop,
   *  restart) came while the multi copy finished. */
  private async search(
    engine: Engine,
    multi: Engine | null,
    job: Job,
    moves: string[],
    epoch: number,
  ): Promise<{
    run: Run;
    r: SearchResult | null;
    mr: SearchResult | null;
    ended: Run['stop'];
    evicted: Eviction | null;
  }> {
    const chess = new Chess();
    for (const m of moves) play(chess, m);
    const budget = this.passNodes[job.pass]!;
    const run: Run = {
      job,
      epoch,
      fen: chess.fen(),
      budget,
      engine: engine.name,
      main: { lines: [], nps: null, nodes: null },
      multi: multi && { lines: [], nps: null, nodes: null },
      startedAt: this.now,
      stop: null,
      evicted: null,
    };
    this.run = run;
    this.publishQueue(); // after `run` is set: a Job is never in neither place
    this.publishSearch(run);
    const limit = { nodes: budget };
    const opts = { hashMb: PASS_HASH_MB[job.pass], newGame: true };
    // The multi copy's failure is not the Job's: its exit handler restarts it, and the Job keeps the main copy's eval.
    const other = multi?.search(moves, limit, opts).catch(() => null) ?? Promise.resolve(null);
    let r: SearchResult;
    try {
      r = await engine.search(moves, limit, opts);
    } catch {
      const ended = run.stop; // decided when the main copy ended: not by a stop sent while waiting for the multi copy
      await (void multi?.stop().catch(() => {}), other); // the Job is over: so is the multi copy's search
      this.run = null;
      return { run, r: null, mr: null, ended, evicted: run.evicted };
    }
    const { stop, evicted } = run; // as for a crash: the Job's outcome is the main copy's
    const mr = await other; // on its own budget
    const ended = run.stop === 'drop' || run.stop === 'restart' ? run.stop : stop;
    this.run = null;
    this.copies.main.backoff = RESTART_MIN_MS;
    if (mr) this.copies.multi.backoff = RESTART_MIN_MS;
    return { run, r, mr, ended, evicted: ended === stop ? evicted : null };
  }

  private async runJob(engine: Engine, multi: Engine | null, job: Job): Promise<void> {
    const { boardId, ply } = job;
    const rs = this.site.event(job.tourId);
    const labels = { tier: job.tier, pass: String(job.pass) };
    if (!rs) return void jobs.inc({ ...labels, outcome: 'dropped' });
    const moves = rs
      .board(boardId)!
      .plies.slice(1, ply + 1)
      .map((p) => p.move!.uci);
    const { run, r, mr, ended, evicted } = await this.search(engine, multi, job, moves, rs.epoch(boardId));
    // The Event may have been removed meanwhile: then nothing of this Job is recorded or requeued.
    const stop = this.site.event(job.tourId) === rs ? ended : 'drop';
    if (!r) {
      // The search rejected: the engine died. A Job we quit the engine under (restart) is not its crash.
      if (stop === 'restart') {
        this.queue.requeue(job, this.now);
        jobs.inc({ ...labels, outcome: 'interrupted' });
      } else if (stop === 'drop') jobs.inc({ ...labels, outcome: 'dropped' });
      else {
        const crash = this.queue.crashed(job, this.now);
        if (crash === 'dead') this.persistDead();
        jobs.inc({
          ...labels,
          outcome: { requeued: 'crashed', dead: 'dead_lettered', dropped: 'dropped' }[crash],
        });
      }
      this.publishQueue();
      return;
    }
    if (stop === 'drop') return void jobs.inc({ ...labels, outcome: 'dropped' });
    let recorded = false;
    if (stop === 'restart') jobs.inc({ ...labels, outcome: 'interrupted' });
    else {
      if (evicted) evictions.inc({ reason: evicted }); // not before: a halt may override the stop
      const elapsed = this.now - run.startedAt;
      const kind: T.EvalKind = stop ? 'provisional' : 'complete';
      const e = toEval(r, ply, run.fen, kind, mr);
      const prev = rs.board(boardId)?.plies[ply]?.eval;
      // An interrupted deepening Job (Pass ≥ 1) is kept, as Complete, only if it got deeper than the eval it replaces.
      const kept = !!e && !!stop && job.pass > 0 && (!prev || e.depth > prev.depth);
      const reached = prev?.kind === 'complete' ? nodesOf(prev) : 0; // a kept one never lowers the Pass reached
      // A Complete search reached its Pass (its budget), even if it ended early (mate, a terminal position): else it
      // would be queued again for the same Pass. A stopped one did not, even if it searched past its budget.
      const searched = Math.min(r.info?.nodes ?? 0, run.budget - 1);
      const record: (T.Eval & { nodes: number }) | null =
        e && (!stop || job.pass === 0 || kept)
          ? {
              ...e,
              kind: kept ? 'complete' : kind,
              nodes: kept ? Math.max(searched, reached) : stop ? searched : run.budget,
            }
          : null;
      jobs.inc({ ...labels, outcome: record ? 'recorded' : e ? 'discarded' : 'empty' });
      if (record) {
        recorded = true;
        this.recordJob(job, elapsed, kind, record, run);
        // A short eviction (stale) must not replace a deeper Provisional eval of the same ply; a Complete eval never
        // replaces one that searched further, unless it is a kept deepening search.
        const replaces =
          !prev ||
          (record.kind === 'complete'
            ? kept || prev.kind !== 'complete' || nodesOf(prev) <= record.nodes
            : prev.depth <= record.depth);
        if (replaces) rs.setEval(boardId, ply, record, run.epoch);
      }
      if (evicted) this.noteEviction(job, evicted, rs.board(boardId)?.plies[ply]?.eval?.depth ?? null); // what it kept
    }
    // Stopped, a correction bumped the epoch (eval refused), or done at this Pass: queue the ply's next Pass, if any and
    // if the ply still exists (an empty search is not searched again).
    if (stop || run.epoch !== rs.epoch(boardId) || recorded) {
      const pass = this.nextPass(rs.board(boardId)?.plies[ply]?.eval, ply);
      if (pass !== null) this.queue.requeue({ ...job, pass }, this.now);
    }
  }

  /** Some Event has a Round: keep the engines running. */
  private get someWork(): boolean {
    return this.site.events.some((rs) => rs.round);
  }

  private noteEviction(job: Job, reason: Eviction, depth: number | null): void {
    this.evicted.unshift({
      tourId: job.tourId,
      boardId: job.boardId,
      board: job.board,
      ply: job.ply,
      reason,
      depth,
      at: this.now,
    });
    this.evicted.length = Math.min(this.evicted.length, EVICTIONS_KEPT);
  }

  /** Duration and the Admin timing samples are the Job's (main copy's depth); depth and nps also per copy. kind: whether
   *  the Job ran its full budget (a kept interrupted deepening search counts as provisional here). */
  private recordJob(job: Job, ms: number, kind: T.EvalKind, e: T.Eval, run: Run): void {
    const labels = { tier: job.tier, pass: String(job.pass), kind };
    jobDuration.observe(labels, ms / 1000);
    jobDepth.observe({ ...labels, role: 'main' }, e.depth);
    if (e.multi) jobDepth.observe({ ...labels, role: 'multi' }, e.multi.depth);
    for (const role of ROLES) {
      const nps = run[role]?.nps ?? null;
      if (nps !== null) jobNps.observe({ ...labels, role }, nps);
    }
    this.samples.push({ ms, depth: e.depth, kind, pass: job.pass });
    if (this.samples.filter((s) => s.pass === job.pass).length > TIMING_WINDOW) {
      this.samples.splice(
        this.samples.findIndex((s) => s.pass === job.pass),
        1,
      );
    }
  }

  private onInfo(role: T.EngineRole, info: UciInfo): void {
    const run = this.run;
    const half = run?.[role];
    if (!run || !half || run.stop || !info.score || info.score.bound) return;
    const line = toLine(info, run.job.ply, run.fen);
    if (!line) return;
    half.lines[info.multipv - 1] = line;
    half.nps = info.nps ?? half.nps;
    if (info.multipv === 1) half.nodes = info.nodes ?? half.nodes;
    this.publishSearch(run);
  }

  private publishSearch(run: Run): void {
    const lines = run.main.lines.filter(Boolean);
    const others = run.multi?.lines.filter(Boolean);
    const { boardId, ply, tier, pass } = run.job;
    this.site.setSearch(
      {
        boardId,
        ply,
        engine: run.engine,
        depth: lines[0]?.depth ?? 0,
        nps: run.main.nps,
        lines,
        multi: others ? { depth: others[0]?.depth ?? 0, nps: run.multi!.nps, lines: others } : null,
        startedAt: run.startedAt,
        tier,
        pass,
        nodes: run.main.nodes,
        budget: run.budget,
      },
      run.job.tourId,
    );
  }

  private cancelPendingRestart(role: T.EngineRole): void {
    const c = this.copies[role];
    c.cancelRestart?.();
    c.cancelRestart = null;
  }

  /** Relaunch that copy after its backoff (doubling up to RESTART_MAX_MS); one pending per copy. */
  private scheduleRestart(role: T.EngineRole): void {
    const c = this.copies[role];
    if (!this.wanted || c.cancelRestart) return;
    const delay = c.backoff;
    c.backoff = Math.min(2 * delay, RESTART_MAX_MS);
    c.restarts++;
    c.cancelRestart = (this.opts.after ?? timeout)(delay, () => {
      c.cancelRestart = null;
      void this.serial(async () => {
        if (!this.wanted || c.engine) return;
        await this.ensureEngine(role);
        if (c.engine) this.wake();
      });
    });
  }

  /** Launch; on failure remember it and retry with backoff. Never throws. */
  private async ensureEngine(role: T.EngineRole): Promise<void> {
    const c = this.copies[role];
    try {
      await this.launchEngine(role);
      c.launchFailed = false;
    } catch (err) {
      console.error(`scheduler: ${role} engine launch failed:`, err);
      c.launchFailed = true;
      this.scheduleRestart(role);
    }
  }

  private async launchEngine(role: T.EngineRole): Promise<void> {
    const cfg = this.site.settings.engine ?? this.opts.defaultEngine;
    let started: Engine | undefined;
    try {
      started = await (this.opts.launch ?? ((c) => Engine.start(c.path)))(cfg, role);
      for (const [k, v] of copyOptions(cfg, role)) started.setOption(k, v);
      await started.isReady();
    } catch (err) {
      void started?.quit();
      throw err;
    }
    const engine = started;
    const c = this.copies[role];
    engine.on('info', (info) => this.onInfo(role, info));
    engine.on('exit', (code, signal) => {
      if (c.engine !== engine) return;
      console.error(`scheduler: ${role} engine exited (${code ?? signal})`);
      c.engine = null;
      this.publishQueue();
      this.scheduleRestart(role);
    });
    c.engine = engine;
  }

  /** Tell both copies to stop searching; resolves once each has. */
  private async stopEngines(): Promise<void> {
    await Promise.all(this.engines.map((e) => e.stop().catch(() => {})));
  }

  /** Inside serial only, after halt(). */
  private async quitEngines(): Promise<void> {
    const old = this.engines;
    for (const role of ROLES) this.copies[role].engine = null;
    await Promise.all(old.map((e) => e.quit()));
  }

  /** Inside serial only. Stop the running Job (recorded per `how`) and wait for the loop to end. */
  private async halt(how: 'drop' | 'restart'): Promise<void> {
    this.halting = true;
    if (this.run && this.copies.main.engine) {
      this.run.stop = how;
      await this.stopEngines();
    }
    await this.loop;
    this.halting = false;
  }
}
