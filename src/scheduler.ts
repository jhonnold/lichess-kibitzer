import { Chess } from 'chess.js';
import { copyOptions } from '../shared/engine-config.js';
import { noLegalMoves, type DeepMode } from '../shared/deep.js';
import { nextPass, nodesOf, PASS_HASH_MB, PASS_NODES, POOL_MB, processMb, type PassNodes } from '../shared/passes.js';
import { Queue, type EvictedJob, type Eviction, type Job } from '../shared/queue.js';
import { passTimings, type JobSample, type JobTiming } from '../shared/timing.js';
import type * as T from '../shared/types.js';
import { DeepScheduler, type DeepLanes, type DeepProgress, type DeepResult } from './deep.js';
import { newCopy, RESTART_MAX_MS, RESTART_MIN_MS, timeout, type Copy, type EngineState } from './engine-copy.js';
import { Engine, type SearchResult } from './engine/engine.js';
import type { UciInfo } from './engine/uci-parser.js';
import type { RoundInfo } from './lichess/api.js';
import type { SourceFactory } from './lichess/stream.js';
import { evictions, jobDepth, jobDuration, jobNps, jobs, pauses } from './metrics.js';
import { Feed } from './feed.js';
import type { OpeningFetch } from './opening.js';
import { evalOfLines, toEval, toLine } from './pv.js';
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
  poolMb?: number; // memory the running and paused Jobs' processes may take (estimated); default POOL_MB (tests: small)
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

/** Why a Run's search ended early. preempt: stopped for `evicted` (its Pass was turned off, or the pool needed room;
 *  recorded as a stopped search: Provisional, or kept if deeper); restart: engine config change (requeued unrecorded); drop: Round swap, Event removed or shutdown; reap:
 *  its position is no longer queued at its Pass, or changed (nothing recorded). */
type Stop = null | 'preempt' | 'restart' | 'drop' | 'reap';

/** Both copies' results once both have ended. r null: the main copy's search rejected (it died). stop/evicted: as when
 *  the main copy ended (a stop while only the multi copy searches cuts its Lines short, nothing else). */
interface Outcome {
  r: SearchResult | null;
  mr: SearchResult | null;
  stop: Stop;
  evicted: Eviction | null;
}

/** A started Job, on its own two processes (multi null: it could not be launched), each on the Job's node budget. It
 *  runs (this.run), or is paused (SIGSTOP) while its Job waits in the Queue, marked started (search-budgets ADR 0001). */
interface Run {
  job: Job;
  rs: RoundState;
  epoch: number;
  fen: string;
  budget: number; // the Job's node budget, on each copy
  engine: string; // the main copy's name
  proc: { main: Engine; multi: Engine | null };
  main: Half;
  multi: Half | null;
  startedAt: number; // now − time searched, as of the last resume (the Viewer's elapsed time)
  activeMs: number; // time searched before the current slice
  sliceStart: number | null; // null while paused
  pauses: number;
  mainDone: boolean;
  stop: Stop;
  evicted: Eviction | null;
  ending: boolean; // its processes are quit or killed on purpose: their exits are not crashes
  queued: boolean; // paused, its Job waiting in the Queue (marked started)
  detach: (() => void)[]; // removes this Run's listeners from its processes
  settled: Promise<void>; // the Job is finished (recorded, requeued or dropped) and its processes told to go
  yield: (() => void) | null; // ends the loop's wait for this Run: it was paused
}

const keyOf = (j: { boardId: string; ply: number }) => `${j.boardId}:${j.ply}`;
/** The Job without its started mark: its processes are gone. */
const fresh = (job: Job): Job => {
  const j = { ...job };
  delete j.started;
  return j;
};

const play = (chess: Chess, uci: string) =>
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

/**
 * Drives the Current Round: every Board's moves are recorded from the source; Tracked boards get Jobs from the Queue,
 * run one at a time as `go nodes` searches (SoftNodes, a fresh `ucinewgame` and the Pass's Hash) on both copies at once,
 * each copy on its own budget. Each started Job has its own two processes: a Job that gives way to another is paused
 * (SIGSTOP), not stopped, and resumed later with no work lost (search-budgets ADR 0001). Each position is searched once
 * per Pass (shared/passes.ts): Pass 0 first, Pass 1 in the free time. The main copy decides the Job's outcome; the multi
 * copy only adds Lines, and Jobs run without it while it cannot be launched. Deep analysis runs alongside on its own
 * engine pair (DeepScheduler, src/deep.ts). Public methods are serialised; the search loop and the source/engine
 * handlers run outside that and stay synchronous apart from the launch and search awaits.
 */
export class Scheduler {
  private readonly queue = new Queue();
  private readonly feeds = new Map<string, Feed>();
  private readonly copies: Record<T.EngineRole, Copy> = { main: newCopy(), multi: newCopy() };
  private run: Run | null = null; // the running Job
  private readonly started = new Map<string, Run>(); // every started Job (running and paused), by boardId:ply
  private readonly stopping = new Set<Run>(); // paused Runs stopped to make room, until their results are in
  private readonly quitting = new Set<Promise<void>>(); // finished Jobs' processes on their way out
  private launching: Job | null = null; // out of the Queue, its processes being launched
  /** A finished Job's process per copy, kept for the next Job (each search starts with `ucinewgame`); with its exit
   *  listener's remover. */
  private readonly spare: Record<T.EngineRole, { engine: Engine; detach: () => void } | null> = {
    main: null,
    multi: null,
  };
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

  /** The running Job's main process. Null while no Job runs. */
  get engine(): Engine | null {
    return this.run?.proc.main ?? null;
  }

  /** The running Job's processes. */
  get engines(): Engine[] {
    const r = this.run;
    return r ? [r.proc.main, ...(r.proc.multi ? [r.proc.multi] : [])] : [];
  }

  /** The paused Jobs (copies), with the nodes their main copy has searched. */
  get paused(): { job: Job; nodes: number | null; budget: number }[] {
    return [...this.started.values()]
      .filter((r) => r !== this.run)
      .map((r) => ({
        job: this.queue.get(r.job.boardId, r.job.ply) ?? { ...r.job }, // as queued: its tier may have changed
        nodes: r.main.nodes,
        budget: r.budget,
      }));
  }

  /** Up unless that copy's last process crashed (a relaunch backoff is pending) or could not be launched; Jobs run only
   *  while the main copy is up. deep_*: the deep pair. */
  copyState(role: CopyRole): EngineState {
    if (role === 'deep_main' || role === 'deep_multi')
      return this.deepPool.copyState(role === 'deep_main' ? 'main' : 'multi');
    const c = this.copies[role];
    if (!this.wanted) return null;
    return !c.cancelRestart && !c.launchFailed ? 'up' : 'restarting';
  }

  /** Crashes and failed launches of that copy since process start (each sets a relaunch backoff). */
  copyRestarts(role: CopyRole): number {
    if (role === 'deep_main' || role === 'deep_multi')
      return this.deepPool.copyRestarts(role === 'deep_main' ? 'main' : 'multi');
    return this.copies[role].restarts;
  }

  /** The estimated memory of the started Jobs' processes, and the cap it is held under (MB). */
  get pool(): { usedMb: number; capMb: number } {
    return { usedMb: this.usedMb, capMb: this.opts.poolMb ?? POOL_MB };
  }

  /** Live processes per copy: the running and paused Jobs', and the spare. */
  get processes(): Record<T.EngineRole, number> {
    const n = { main: 0, multi: 0 };
    for (const r of [...this.started.values(), ...this.stopping])
      for (const role of ROLES) if (r.proc[role] && !r.proc[role].exited) n[role]++;
    for (const role of ROLES) if (this.spare[role]) n[role]++;
    return n;
  }

  private get usedMb(): number {
    let mb = 0;
    for (const r of this.started.values()) mb += (r.proc.multi ? 2 : 1) * processMb(r.job.pass);
    return mb;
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
      await this.halt('drop', tourId);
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
      await this.halt('drop', tourId);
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
      this.wanted = true;
      this.wake();
    });
  }

  /** Save the config; if a Round is followed, kill every started Job's processes now (requeued unrecorded, from scratch)
   *  and launch each copy once to check the config; the deep pair restarts too. A failed launch rejects (the first error)
   *  and that copy retries with backoff. */
  setEngine(cfg: T.EngineConfig): Promise<void> {
    return this.serial(async () => {
      this.site.setEngine(cfg);
      await this.deepPool.setEngine();
      if (!this.wanted) return;
      await this.halt('restart');
      let failed: unknown = null;
      for (const role of ROLES) {
        const c = this.copies[role];
        this.cancelPendingRestart(role);
        c.backoff = RESTART_MIN_MS;
        try {
          await (await this.launchEngine(role)).quit();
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

  /** Shutdown: kill every started Job's processes, stop every source, quit the deep pair, clear the Queue. */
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

  /** Inside serial only: engines wanted from now; a pending relaunch backoff ends now. */
  private async wantEngines(): Promise<void> {
    this.wanted = true;
    for (const role of ROLES) {
      this.cancelPendingRestart(role);
      this.copies[role].backoff = RESTART_MIN_MS;
    }
  }

  /** Inside serial only, after halt() and with no Round wanted: no restarts pending, no search. */
  private async idleEngines(): Promise<void> {
    for (const role of ROLES) {
      this.cancelPendingRestart(role);
      Object.assign(this.copies[role], { backoff: RESTART_MIN_MS, launchFailed: false });
    }
    await this.quitSpares();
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
    const running = this.run?.job ?? this.launching; // already out of the Queue (a paused Job is in it)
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

  /** After every Queue change: kill paused Runs it no longer wants, publish it, then pause the running Job if the Queue
   *  says so (stop it when its Pass was turned off), or start the loop. */
  private wake(): void {
    this.reap();
    this.publishQueue();
    const run = this.run;
    if (!run) return this.kick();
    if (run.stop) return;
    const why = this.queue.preempt(run.job, this.maxPass);
    if (!why) return;
    if (run.job.pass > this.maxPass) {
      run.stop = 'preempt';
      run.evicted = why;
      void this.stopEngines(run);
      return;
    }
    this.pause(run, why);
  }

  /** SIGSTOP the running Job's processes and put its Job back in the Queue, marked started. A Pass 0 Job leaves a
   *  Provisional eval from its Lines so far, as a stopped one did. */
  private pause(run: Run, why: Eviction): void {
    const now = this.now;
    run.proc.main.pause();
    run.proc.multi?.pause();
    run.activeMs += now - (run.sliceStart ?? now);
    run.sliceStart = null;
    run.pauses++;
    this.run = null;
    run.queued = this.queue.requeue({ ...run.job, started: true }, now);
    // Its ply is gone: kill it.
    if (!run.queued) void this.kill(run, 'reap');
    else {
      if (run.job.pass === 0) this.provisional(run);
      pauses.inc({ reason: why });
      const { boardId, ply } = run.job;
      this.noteEviction(run.job, why, run.rs.board(boardId)?.plies[ply]?.eval?.depth ?? null, 'paused');
    }
    this.publishQueue();
    run.yield?.();
  }

  /** A paused Pass 0 Job's Lines so far as a Provisional eval, unless the ply has a deeper one. */
  private provisional(run: Run): void {
    const { boardId, ply } = run.job;
    if (run.mainDone || this.site.event(run.job.tourId) !== run.rs) return;
    const e = evalOfLines(run.main.lines.filter(Boolean), run.multi?.lines.filter(Boolean), run.multi?.nodes);
    if (!e) return;
    const prev = run.rs.board(boardId)?.plies[ply]?.eval;
    if (prev && prev.depth > e.depth) return;
    const nodes = Math.min(run.main.nodes ?? 0, run.budget - 1);
    run.rs.setEval(boardId, ply, { ...e, nodes, pass: run.job.pass }, run.epoch);
  }

  /** Kill each paused Run whose Job is no longer queued at its Pass (a correction, an untrack, its Event or Pass gone),
   *  or whose position changed (a correction bumped the epoch). */
  private reap(): void {
    for (const run of this.started.values()) {
      if (run === this.run) continue;
      const { boardId, ply, pass } = run.job;
      const q = this.queue.get(boardId, ply);
      if (
        q?.started &&
        q.pass === pass &&
        this.site.event(run.job.tourId) === run.rs &&
        run.rs.epoch(boardId) === run.epoch
      )
        continue;
      void this.kill(run, 'reap');
    }
  }

  /** Before a new Job starts: while its processes would take the pool over its cap, stop the paused Job that has done
   *  the least work (its main copy's nodes). Its result is recorded as a stopped search's, and it is queued again from
   *  scratch. The running Job is never stopped for room. */
  private makeRoom(needMb: number): void {
    const cap = this.opts.poolMb ?? POOL_MB;
    while (this.usedMb + needMb > cap) {
      let least: Run | null = null;
      for (const r of this.started.values()) {
        if (r === this.run || !r.queued || r.stop) continue;
        if (!least || (r.main.nodes ?? 0) < (least.main.nodes ?? 0)) least = r;
      }
      if (!least) return;
      this.started.delete(keyOf(least.job));
      this.stopping.add(least);
      this.queue.take(least.job.boardId, least.job.ply); // out of the Queue until its result is in
      least.queued = false;
      least.stop = 'preempt';
      least.evicted = 'pool';
      void this.stopEngines(least); // resumes it: `stop` ends its search within a depth
    }
  }

  /** End a Run's processes now (SIGKILL), on purpose; `stop` says what becomes of its Job (finish). A queued Job of it
   *  starts from scratch next time. Resolves once they have exited. */
  private kill(run: Run, stop: 'restart' | 'drop' | 'reap'): Promise<void> {
    run.stop = stop;
    run.ending = true;
    run.queued = false;
    const k = keyOf(run.job);
    if (this.started.get(k) === run) this.started.delete(k);
    this.queue.markStarted(run.job.boardId, run.job.ply, false);
    return Promise.all([run.proc.main.kill(), run.proc.multi?.kill()]).then(() => {});
  }

  private publishQueue(): void {
    this.site.setQueue({
      current: this.queue.current().map(({ boardId, ply }) => ({ boardId, ply })),
      backfill: this.queue.backfillCount(),
      deferred: this.queue.deferred().map(({ boardId, ply }) => ({ boardId, ply })),
      deep: this.deep.map(({ boardId, left, total }) => ({ boardId, left, total })),
    });
  }

  private get canRun(): boolean {
    return !this.halting && this.wanted && !this.copies.main.cancelRestart && this.site.settings.passes !== null;
  }

  private kick(): void {
    if (this.busy || !this.canRun) return;
    this.busy = true;
    this.loop = this.work();
  }

  private async work(): Promise<void> {
    try {
      while (this.canRun) {
        const job = this.queue.next(this.maxPass);
        if (!job) return;
        const rs = this.site.event(job.tourId);
        if (!rs) {
          jobs.inc({ tier: job.tier, pass: String(job.pass), outcome: 'dropped' });
          continue;
        }
        // A paused Job resumes (its tier may have changed meanwhile); any other starts on its own processes.
        let run = this.started.get(keyOf(job)) ?? null;
        if (run) run.job = fresh(job);
        else {
          this.makeRoom(2 * processMb(job.pass));
          run = await this.startRun(fresh(job), rs);
        }
        if (!run) continue;
        await this.resumeRun(run);
        this.site.setSearch(null, null);
      }
    } catch (err) {
      console.error('scheduler:', err);
    } finally {
      this.run = null;
      this.busy = false;
    }
  }

  /** Launch both copies for the Job and start their searches (position `moves`, the Pass's budget and Hash after a
   *  `ucinewgame`), as a started Run, not running yet. null: the main copy could not be launched (the Job is requeued
   *  unrecorded and the main copy backs off), or a halt came meanwhile (requeued). */
  private async startRun(job: Job, rs: RoundState): Promise<Run | null> {
    this.launching = job;
    let main: Engine | null;
    let multi: Engine | null;
    try {
      [main, multi] = await Promise.all([
        this.launchCopy('main'),
        this.copies.multi.cancelRestart ? null : this.launchCopy('multi'),
      ]);
    } finally {
      this.launching = null;
    }
    if (!main || this.halting || this.site.event(job.tourId) !== rs) {
      this.queue.requeue(job, this.now);
      await Promise.all([main?.quit(), multi?.quit()]);
      return null;
    }
    const moves = rs
      .board(job.boardId)!
      .plies.slice(1, job.ply + 1)
      .map((p) => p.move!.uci);
    const chess = new Chess();
    for (const m of moves) play(chess, m);
    const budget = this.passNodes[job.pass]!;
    const run: Run = {
      job,
      rs,
      epoch: rs.epoch(job.boardId),
      fen: chess.fen(),
      budget,
      engine: main.name,
      proc: { main, multi },
      main: { lines: [], nps: null, nodes: null },
      multi: multi && { lines: [], nps: null, nodes: null },
      startedAt: this.now,
      activeMs: 0,
      sliceStart: null,
      pauses: 0,
      mainDone: false,
      stop: null,
      evicted: null,
      ending: false,
      queued: false,
      detach: [],
      settled: Promise.resolve(),
      yield: null,
    };
    for (const role of ROLES) {
      const e = run.proc[role];
      if (!e) continue;
      const info = (i: UciInfo) => this.onInfo(run, role, i);
      const exit = (code: number | null, signal: NodeJS.Signals | null) => this.onExit(run, role, code, signal);
      e.on('info', info);
      e.on('exit', exit);
      run.detach.push(() => e.off('info', info).off('exit', exit));
    }
    const limit = { nodes: budget };
    const opts = { hashMb: PASS_HASH_MB[job.pass], newGame: true };
    // The multi copy's failure is not the Job's: it backs off, and the Job keeps the main copy's eval.
    const other = multi?.search(moves, limit, opts).catch(() => null) ?? Promise.resolve(null);
    const done: Promise<Outcome> = main.search(moves, limit, opts).then(
      async (r) => {
        run.mainDone = true;
        const { stop, evicted } = run; // the Job's outcome is the main copy's
        return { r, mr: await other, stop, evicted };
      },
      async () => {
        const { stop, evicted } = run;
        run.ending = true; // the Job is over: so is the multi copy's search
        void multi?.kill();
        await other;
        return { r: null, mr: null, stop, evicted };
      },
    );
    run.settled = done.then((o) => this.finish(run, o)).catch((err) => console.error('scheduler:', err));
    this.started.set(keyOf(job), run);
    return run;
  }

  /** Run (or resume) it until it finishes or is paused. */
  private resumeRun(run: Run): Promise<void> {
    const now = this.now;
    run.queued = false; // next() took its Job
    run.sliceStart = now;
    run.startedAt = now - run.activeMs;
    this.run = run;
    run.proc.main.resume();
    run.proc.multi?.resume();
    const paused = new Promise<void>((resolve) => (run.yield = resolve));
    this.publishQueue(); // after `run` is set: a Job is never in neither place
    this.publishSearch(run);
    this.wake(); // it may have to give way already (its Board moved on while it was launched)
    return Promise.race([run.settled.then(() => {}), paused]);
  }

  /** Both copies ended (budget, crash, stop or kill), running or paused: record the Job, requeue it for its next Pass,
   *  count its crash, or drop it, by `run.stop` and the Outcome. Its processes are told to quit. */
  private finish(run: Run, o: Outcome): void {
    const k = keyOf(run.job);
    if (this.started.get(k) === run) this.started.delete(k);
    this.stopping.delete(run);
    const wasPaused = this.run !== run;
    const queued = run.queued;
    run.queued = false;
    if (!wasPaused) {
      this.run = null;
      run.activeMs += this.now - (run.sliceStart ?? this.now);
      run.sliceStart = null;
    }
    run.yield = null;
    for (const d of run.detach) d();
    if (!run.ending) {
      run.ending = true;
      for (const role of ROLES) {
        const e = run.proc[role];
        if (e) this.keepSpare(role, e);
      }
    }
    const { job } = run;
    const labels = { tier: job.tier, pass: String(job.pass) };
    if (run.stop === 'drop' || run.stop === 'reap') return void jobs.inc({ ...labels, outcome: 'dropped' });
    if (run.stop === 'restart') {
      if (!queued) this.queue.requeue(job, this.now); // a paused one is still queued
      jobs.inc({ ...labels, outcome: 'interrupted' });
      return this.publishQueue();
    }
    if (queued) this.queue.take(job.boardId, job.ply); // it finished while paused: its queued entry is done
    this.record(run, o);
    this.publishQueue();
    if (wasPaused) this.kick();
  }

  /** The Job's search ended by itself (budget, crash) or was stopped because its Pass was turned off. */
  private record(run: Run, { r, mr, stop, evicted }: Outcome): void {
    const { job, rs } = run;
    const { boardId, ply } = job;
    const labels = { tier: job.tier, pass: String(job.pass) };
    // The Event may have been removed meanwhile: then nothing of this Job is recorded or requeued.
    if (this.site.event(job.tourId) !== rs) return void jobs.inc({ ...labels, outcome: 'dropped' });
    if (!r) {
      // The search rejected: the engine died.
      const crash = this.queue.crashed(job, this.now);
      if (crash === 'dead') this.persistDead();
      jobs.inc({
        ...labels,
        outcome: { requeued: 'crashed', dead: 'dead_lettered', dropped: 'dropped' }[crash],
      });
      return;
    }
    this.copies.main.backoff = RESTART_MIN_MS;
    if (mr) this.copies.multi.backoff = RESTART_MIN_MS;
    let recorded = false;
    if (evicted) evictions.inc({ reason: evicted });
    const elapsed = run.activeMs;
    const kind: T.EvalKind = stop ? 'provisional' : 'complete';
    const e = toEval(r, ply, run.fen, kind, mr);
    const prev = rs.board(boardId)?.plies[ply]?.eval;
    // An interrupted deepening Job (Pass ≥ 1) is kept, as Complete, only if it got deeper than the eval it replaces.
    const kept = !!e && !!stop && job.pass > 0 && (!prev || e.depth > prev.depth);
    const reached = prev?.kind === 'complete' ? nodesOf(prev) : 0; // a kept one never lowers the Pass reached
    // A Complete search reached its Pass (its budget), even if it ended early (mate, a terminal position): else it
    // would be queued again for the same Pass. A stopped one did not, even if it searched past its budget.
    const searched = Math.min(r.info?.nodes ?? 0, run.budget - 1);
    // Its Pass is the Job's, unless a kept one carries the nodes of the eval it replaces: then that eval's Pass (none
    // recorded: none), so the Pass shown matches the nodes shown.
    const pass = kept && reached > searched ? prev?.pass : job.pass;
    const record: (T.Eval & { nodes: number }) | null =
      e && (!stop || job.pass === 0 || kept)
        ? {
            ...e,
            kind: kept ? 'complete' : kind,
            nodes: kept ? Math.max(searched, reached) : stop ? searched : run.budget,
            ...(pass === undefined ? {} : { pass }),
          }
        : null;
    jobs.inc({ ...labels, outcome: record ? 'recorded' : e ? 'discarded' : 'empty' });
    if (record) {
      recorded = true;
      this.recordJob(job, elapsed, kind, record, run);
      // A short stopped search must not replace a deeper Provisional eval of the same ply; a Complete eval never
      // replaces one that searched further, unless it is a kept deepening search.
      const replaces =
        !prev ||
        (record.kind === 'complete'
          ? kept || prev.kind !== 'complete' || nodesOf(prev) <= record.nodes
          : prev.depth <= record.depth);
      if (replaces) rs.setEval(boardId, ply, record, run.epoch);
    }
    if (evicted) this.noteEviction(job, evicted, rs.board(boardId)?.plies[ply]?.eval?.depth ?? null, 'dropped');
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

  private noteEviction(job: Job, reason: Eviction, depth: number | null, action: EvictedJob['action']): void {
    this.evicted.unshift({
      tourId: job.tourId,
      boardId: job.boardId,
      board: job.board,
      ply: job.ply,
      reason,
      action,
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
      const nps = this.npsOf(run, role);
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

  /** A line of that Run's process (also one still in the pipe when it was paused). */
  private onInfo(run: Run, role: T.EngineRole, info: UciInfo): void {
    const half = run[role];
    if (!half || run.stop || !info.score || info.score.bound) return;
    const line = toLine(info, run.job.ply, run.fen);
    if (!line) return;
    half.lines[info.multipv - 1] = line;
    half.nps = info.nps ?? half.nps;
    if (info.multipv === 1) half.nodes = info.nodes ?? half.nodes;
    if (run === this.run) this.publishSearch(run);
  }

  /** A process of that Run exited: a crash unless the Run ends it on purpose. The copy backs off before its next launch;
   *  the Run's search rejects, and finish() counts the Job's crash. */
  private onExit(run: Run, role: T.EngineRole, code: number | null, signal: NodeJS.Signals | null): void {
    if (run.ending) return;
    console.error(`scheduler: ${role} engine exited (${code ?? signal})`);
    this.scheduleRestart(role);
    this.publishQueue();
  }

  /** The engine's nps counts wall time, so a Run that was paused uses its nodes over the time it searched. */
  private npsOf(run: Run, role: T.EngineRole): number | null {
    const h = run[role];
    if (!h || !run.pauses) return h?.nps ?? null;
    const ms = run.activeMs + (run.sliceStart === null ? 0 : this.now - run.sliceStart);
    return h.nodes !== null && ms > 0 ? Math.round((h.nodes / ms) * 1000) : h.nps;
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
        nps: this.npsOf(run, 'main'),
        lines,
        multi: others
          ? {
              depth: others[0]?.depth ?? 0,
              nps: this.npsOf(run, 'multi'),
              nodes: run.multi!.nodes ?? undefined,
              lines: others,
            }
          : null,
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

  /** That copy waits out its backoff (doubling up to RESTART_MAX_MS) before its next launch; one pending per copy. While
   *  the main copy waits, no Job runs; while the multi copy waits, Jobs run without it. */
  private scheduleRestart(role: T.EngineRole): void {
    const c = this.copies[role];
    if (!this.wanted || c.cancelRestart) return;
    const delay = c.backoff;
    c.backoff = Math.min(2 * delay, RESTART_MAX_MS);
    c.restarts++;
    c.cancelRestart = (this.opts.after ?? timeout)(delay, () => {
      c.cancelRestart = null;
      void this.serial(async () => {
        if (this.wanted) this.wake();
      });
    });
  }

  /** A finished Job's process becomes that copy's spare, unless it has one (or no Job is wanted): then it quits. */
  private keepSpare(role: T.EngineRole, e: Engine): void {
    if (this.spare[role] || !this.wanted || this.halting || e.exited) {
      const q = e.quit();
      this.quitting.add(q);
      void q.finally(() => this.quitting.delete(q));
      return;
    }
    const exit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.spare[role]?.engine !== e) return;
      this.spare[role] = null;
      console.error(`scheduler: ${role} engine exited while idle (${code ?? signal})`);
      this.scheduleRestart(role);
      this.publishQueue();
    };
    e.on('exit', exit);
    this.spare[role] = { engine: e, detach: () => e.off('exit', exit) };
  }

  /** Quit both spares (config change, no Round wanted, shutdown); resolves once they have exited. */
  private async quitSpares(): Promise<void> {
    const quits = ROLES.map((role) => {
      const s = this.spare[role];
      this.spare[role] = null;
      s?.detach();
      return s?.engine.quit();
    });
    await Promise.all(quits);
  }

  /** That copy's spare, else a new process for a Job; on failure remember it and back off. Never throws. */
  private async launchCopy(role: T.EngineRole): Promise<Engine | null> {
    const c = this.copies[role];
    const spare = this.spare[role];
    this.spare[role] = null;
    spare?.detach();
    if (spare && !spare.engine.exited) return spare.engine;
    try {
      const e = await this.launchEngine(role);
      c.launchFailed = false;
      return e;
    } catch (err) {
      console.error(`scheduler: ${role} engine launch failed:`, err);
      c.launchFailed = true;
      this.scheduleRestart(role);
      return null;
    }
  }

  /** A new process of that copy: launched, options set, ready. */
  private async launchEngine(role: T.EngineRole): Promise<Engine> {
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
    return started;
  }

  /** Tell the Run's copies to stop searching; resolves once each has. */
  private async stopEngines(run: Run): Promise<void> {
    await Promise.all([run.proc.main, run.proc.multi].map((e) => e?.stop().catch(() => {})));
  }

  /** Inside serial only. Kill the started Jobs (every one, or that Event's; each handled per `how`) and wait for them;
   *  when the running one is among them, also wait for the loop to end. */
  private async halt(how: 'drop' | 'restart', tourId?: string): Promise<void> {
    const mine = (j: Job | null | undefined) => !!j && (tourId === undefined || j.tourId === tourId);
    const runs = [...this.started.values(), ...this.stopping].filter((r) => mine(r.job));
    this.halting = tourId === undefined || mine(this.run?.job) || mine(this.launching);
    const gone = runs.map((r) => this.kill(r, how));
    if (tourId === undefined) gone.push(this.quitSpares(), ...this.quitting);
    await Promise.all([...gone, ...runs.map((r) => r.settled)]);
    if (!this.halting) return;
    await this.loop;
    this.halting = false;
  }
}
