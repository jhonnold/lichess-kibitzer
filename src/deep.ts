import { Chess } from 'chess.js';
import { deepPlies, type DeepMode } from '../shared/deep.js';
import { copyOptions, DEEP_MULTI_PV } from '../shared/engine-config.js';
import { DEEP_HASH_MB, DEEP_NODES } from '../shared/passes.js';
import { MAX_CRASHES } from '../shared/queue.js';
import type { JobSample } from '../shared/timing.js';
import type * as T from '../shared/types.js';
import type { EvalTarget } from './archive-rounds.js';
import { newCopy, RESTART_MAX_MS, RESTART_MIN_MS, timeout, type Copy, type EngineState } from './engine-copy.js';
import { Engine, type SearchResult } from './engine/engine.js';
import type { UciInfo } from './engine/uci-parser.js';
import { jobDepth, jobDuration, jobNps, jobs } from './metrics.js';
import { toEval, toLine } from './pv.js';
import type { SiteState } from './site-state.js';

/** request: ok; the Board is in neither its Event's Current Round nor a Round file; it can still change (in its
 *  Event's Current Round with no result); or every ply is deep-searched already (resume). */
export type DeepResult = 'ok' | 'unknown board' | 'live board' | 'nothing left';
/** A deep request and its progress: left of total plies still to search. */
export interface DeepProgress {
  tourId: string;
  roundId: string;
  boardId: string;
  board: number;
  left: number;
  total: number;
}
/** The ply each lane is searching (null: none). */
export type DeepLanes = Record<T.EngineRole, number | null>;

const ROLES: readonly T.EngineRole[] = ['main', 'multi'];
const TIMING_WINDOW = 200;
const LABELS = { tier: 'backfill', pass: '2' }; // deep searches in the Job metrics

export interface DeepOpts {
  defaultEngine: T.EngineConfig; // used while state.settings.engine is null
  launch?: (cfg: T.EngineConfig, role: T.EngineRole) => Promise<Engine>; // default Engine.start(cfg.path)
  after?: (ms: number, fn: () => void) => () => void; // restart backoff; default setTimeout(unref)
  now?: () => number;
  nodes?: number; // node budget per ply; default DEEP_NODES (tests and the demo: small)
  onProgress?: () => void; // a request's `left` changed, or a request ended
}

/** One lane's finished search of a ply, held until the other lane's lands. */
interface Half {
  r: SearchResult;
  fen: string;
  epoch: number;
  nps: number | null;
  ms: number;
}

/** One copy walking the Board's plies, last first, on its own engine. */
interface Lane {
  role: T.EngineRole;
  next: number[]; // plies still to search, descending
  fresh: boolean; // its next search starts with `ucinewgame`: the run's first, or a relaunched process
  loop: Promise<void> | null;
  fen: string;
  search: T.DeepLane | null;
  crashes: Map<number, number>;
}

/** The Board under deep analysis: the oldest request. ended: stopped, its lanes start no other search. */
interface Run {
  tourId: string;
  roundId: string;
  boardId: string;
  lanes: Record<T.EngineRole, Lane>;
  held: Map<number, { main?: Half; multi?: Half | null }>; // multi null: the multi copy gave up on that ply
  ended: boolean;
}

const play = (chess: Chess, uci: string) =>
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

/**
 * Deep analysis (search-budgets ADR 0002): its own two engine processes, apart from the live Queue and alongside it.
 * One request at a time, oldest first (site.deep). Both copies walk the Board's plies from the last one back to ply 0,
 * each on its own (main: MultiPV 1; multi: MultiPV DEEP_MULTI_PV), each with one `ucinewgame` at the start of the run
 * and the table its previous search left after that. A ply is recorded once both copies have searched it (the first
 * half waits in memory); the next request starts once both are done. A crash or a restart resumes at the next unwritten
 * ply with a cold table; cancel kills both processes. Public methods are serialised; the lanes run outside that.
 */
export class DeepScheduler {
  private readonly copies: Record<T.EngineRole, Copy> = { main: newCopy(), multi: newCopy() };
  private run: Run | null = null;
  private wanted = false; // a request is pending and stop() was not called: keep the engines running
  private ops: Promise<unknown> = Promise.resolve();
  private samples: JobSample[] = []; // the last TIMING_WINDOW recorded plies

  constructor(
    private readonly site: SiteState,
    private readonly opts: DeepOpts,
  ) {}

  /** Node budget per ply. */
  get nodes(): number {
    return this.opts.nodes ?? DEEP_NODES;
  }

  /** Timing samples of recorded plies (Pass 2 = deep), oldest first (copies). */
  get timing(): JobSample[] {
    return this.samples.map((s) => ({ ...s }));
  }

  /** The requests, oldest first, with their progress. */
  get progress(): DeepProgress[] {
    return this.site.deep.map(({ tourId, roundId, boardId, board, left, total }) => ({
      tourId,
      roundId,
      boardId,
      board,
      left: left.length,
      total,
    }));
  }

  /** The ply each lane searches now. */
  get lanes(): DeepLanes {
    return { main: this.run?.lanes.main.search?.ply ?? null, multi: this.run?.lanes.multi.search?.ply ?? null };
  }

  copyState(role: T.EngineRole): EngineState {
    const c = this.copies[role];
    if (!this.wanted) return null;
    return c.engine && !c.cancelRestart && !c.launchFailed ? 'up' : 'restarting';
  }

  copyRestarts(role: T.EngineRole): number {
    return this.copies[role].restarts;
  }

  /** Admin: deep analysis of a finished Board of any Round. restart: every ply; resume: the plies not deep-searched
   *  yet. A repeat request replaces the old one (to the back; its running search is killed). */
  request(tourId: string, roundId: string, boardId: string, mode: DeepMode = 'restart'): Promise<DeepResult> {
    return this.serial(async () => {
      const at = await this.board(tourId, roundId, boardId);
      if (!at) return 'unknown board';
      if (at.current && at.b.result === '*') return 'live board';
      const left = deepPlies(at.b, mode, this.nodes);
      if (!left.length) return 'nothing left';
      if (this.run?.boardId === boardId) await this.stopRun(this.run, 'kill');
      this.site.setDeep({ tourId, roundId, boardId, board: at.b.board, at: this.now, left, total: left.length });
      this.opts.onProgress?.();
      await this.pump();
      return 'ok';
    });
  }

  /** Admin Stop: a running Board's processes are killed and its remaining plies dropped. False: no request. */
  cancel(boardId: string): Promise<boolean> {
    return this.serial(async () => {
      if (this.run?.boardId === boardId) await this.stopRun(this.run, 'kill');
      const had = this.site.cancelDeep(boardId);
      this.opts.onProgress?.();
      await this.pump();
      return had;
    });
  }

  /** Boot: drop a request whose Board is gone or plies are malformed, then go on with the oldest. */
  resume(): Promise<void> {
    return this.serial(async () => {
      for (const req of [...this.site.deep]) {
        const at = await this.board(req.tourId, req.roundId, req.boardId).catch((err: unknown) => {
          console.error(`deep: ${req.boardId}:`, err);
          return undefined;
        });
        if (!at || (at.current && at.b.result === '*')) {
          // Gone, or (a request saved before deep analysis took finished games only) a game still being played.
          console.warn(`deep: request for ${req.boardId} dropped: its Board is ${at ? 'not finished' : 'gone'}`);
          this.site.cancelDeep(req.boardId);
          continue;
        }
        const bad = (ply: number) => !Number.isInteger(ply) || ply < 0 || ply >= at.b.plies.length;
        for (const ply of req.left) if (bad(ply)) this.site.deepDone(req.boardId, ply);
      }
      this.opts.onProgress?.();
      await this.pump();
    });
  }

  /** The engine config changed: relaunch both copies; the running Board goes on, lossily (a cold table). */
  setEngine(): Promise<void> {
    return this.serial(async () => {
      if (!this.wanted) return;
      if (this.run) await this.stopRun(this.run, 'stop');
      await this.quitEngines();
      for (const role of ROLES) this.copies[role].launchFailed = false;
      await this.pump();
    });
  }

  /** Shutdown: kill the running searches, quit the engines. Requests stay (resumed at boot). */
  stop(): Promise<void> {
    return this.serial(async () => {
      if (this.run) await this.stopRun(this.run, 'kill');
      await this.idle();
    });
  }

  private serial<V>(op: () => Promise<V>): Promise<V> {
    const p = this.ops.then(op);
    this.ops = p.catch(() => {});
    return p;
  }

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** That Board, and whether its Round is its Event's Current Round, else from its Round file. */
  private async board(
    tourId: string,
    roundId: string,
    boardId: string,
  ): Promise<{ b: Readonly<T.Board>; current: boolean } | undefined> {
    const rs = this.site.event(tourId);
    if (rs?.round?.roundId === roundId) {
      const b = rs.board(boardId);
      return b && { b, current: true };
    }
    const b = (await this.site.archive.open(tourId, roundId))?.boards.find((x) => x.id === boardId);
    return b && { b, current: false };
  }

  /** Where the run's evals go now: its Event's RoundState while its Round is current, else ArchiveRounds while it holds
   *  the Round; null: neither (the Round file is not read yet). */
  private target(run: Run): EvalTarget | null {
    const rs = this.site.event(run.tourId);
    if (rs?.round && rs.round.roundId === run.roundId) return rs;
    return this.site.archive.round(run.tourId, run.roundId) ? this.site.archive : null;
  }

  /** Inside serial only: with no run, start the oldest request (launching the copies that are down), or idle. */
  private async pump(): Promise<void> {
    if (this.run) return;
    const req = this.site.deep[0];
    if (!req) return this.idle();
    this.wanted = true;
    for (const role of ROLES) {
      if (this.copies[role].engine) continue;
      this.cancelPendingRestart(role);
      this.copies[role].backoff = RESTART_MIN_MS;
      await this.ensureEngine(role);
    }
    const plies = [...req.left].sort((a, b) => b - a);
    const lane = (role: T.EngineRole): Lane => ({
      role,
      next: [...plies],
      fresh: true,
      loop: null,
      fen: '',
      search: null,
      crashes: new Map(),
    });
    const run: Run = {
      tourId: req.tourId,
      roundId: req.roundId,
      boardId: req.boardId,
      lanes: { main: lane('main'), multi: lane('multi') },
      held: new Map(),
      ended: false,
    };
    this.run = run;
    for (const role of ROLES) this.startLane(run, run.lanes[role]);
  }

  /** Inside serial only: end the run; kill: SIGKILL both processes (no restart); stop: stop their searches. */
  private async stopRun(run: Run, how: 'kill' | 'stop'): Promise<void> {
    if (this.run !== run) return;
    run.ended = true;
    this.run = null;
    if (how === 'kill') {
      const old = ROLES.flatMap((role) => {
        const c = this.copies[role];
        const e = c.engine;
        c.engine = null; // before the exit: its handler schedules no restart
        this.cancelPendingRestart(role);
        return e ?? [];
      });
      await Promise.all(old.map((e) => e.kill()));
    } else {
      await Promise.all(ROLES.map((r) => this.copies[r].engine?.stop().catch(() => {})));
    }
    await Promise.all(ROLES.map((r) => run.lanes[r].loop));
    this.publish();
  }

  /** Inside serial only, with no run: no request left, or shutdown. */
  private async idle(): Promise<void> {
    this.wanted = false;
    for (const role of ROLES) {
      this.cancelPendingRestart(role);
      Object.assign(this.copies[role], { backoff: RESTART_MIN_MS, launchFailed: false });
    }
    await this.quitEngines();
    this.publish();
  }

  private async quitEngines(): Promise<void> {
    const old = ROLES.flatMap((r) => this.copies[r].engine ?? []);
    for (const role of ROLES) this.copies[role].engine = null;
    await Promise.all(old.map((e) => e.quit()));
  }

  private startLane(run: Run, lane: Lane): void {
    if (lane.loop || this.run !== run || run.ended) return;
    lane.loop = this.laneWork(run, lane)
      .catch((err: unknown) => console.error(`deep: ${lane.role} lane:`, err))
      .finally(() => (lane.loop = null));
  }

  /** Search the lane's plies in order until none is left, its engine is down, or the run ends. */
  private async laneWork(run: Run, lane: Lane): Promise<void> {
    const live = () => this.run === run && !run.ended;
    for (;;) {
      const ply = lane.next[0];
      const engine = this.copies[lane.role].engine;
      if (!live() || ply === undefined || !engine) return;
      let target = this.target(run);
      if (!target) {
        let read: 'held' | 'missing' | 'failed';
        try {
          read = (await this.site.archive.open(run.tourId, run.roundId)) ? 'held' : 'missing';
        } catch (err) {
          console.error(`deep: ${run.boardId}:`, err);
          read = 'failed';
        }
        if (!live()) return;
        if (read === 'missing') return this.endRun(run, 'its Round file is gone');
        target = this.target(run);
        if (!target) {
          // Unreadable, or released meanwhile (about to become current): a crash of the ply, so no hot loop.
          if (this.crashed(lane, ply)) return this.endRun(run, 'its Round file is unreadable');
          continue;
        }
      }
      const b = target.board(run.boardId);
      if (!b) return this.endRun(run, 'its Board is gone');
      if (ply >= b.plies.length) {
        console.warn(`deep: ${run.boardId}:${ply} dropped: no such ply`); // a correction took it away
        this.drop(run, ply);
        continue;
      }
      const moves = b.plies.slice(1, ply + 1).map((p) => p.move!.uci);
      const chess = new Chess();
      for (const m of moves) play(chess, m);
      const fen = chess.fen();
      const epoch = target.epoch(run.boardId);
      const startedAt = this.now;
      lane.fen = fen;
      lane.search = { ply, depth: 0, nps: null, nodes: null, budget: this.nodes, startedAt, lines: [] };
      this.publish();
      const newGame = lane.fresh;
      lane.fresh = false;
      let r: SearchResult;
      try {
        r = await engine.search(moves, { nodes: this.nodes }, { hashMb: DEEP_HASH_MB, newGame });
      } catch {
        lane.search = null;
        if (!live()) return; // killed or stopped
        this.publish();
        lane.fresh = true; // a relaunched process
        if (!this.crashed(lane, ply)) return void jobs.inc({ ...LABELS, outcome: 'crashed' }); // resumed on relaunch
        console.warn(`deep: ${run.boardId}:${ply} given up by ${lane.role} after ${MAX_CRASHES} crashes`);
        if (lane.role === 'main') return this.drop(run, ply);
        this.take(lane, ply);
        this.hold(run, ply, 'multi', null); // recorded without Lines
        return;
      }
      const nps = lane.search?.nps ?? null;
      lane.search = null;
      if (!live()) return;
      this.copies[lane.role].backoff = RESTART_MIN_MS;
      this.take(lane, ply);
      this.hold(run, ply, lane.role, { r, fen, epoch, nps, ms: this.now - startedAt });
      this.publish();
    }
  }

  /** Count a crash of the lane's ply; true on its MAX_CRASHES-th (its count reset). */
  private crashed(lane: Lane, ply: number): boolean {
    const n = (lane.crashes.get(ply) ?? 0) + 1;
    if (n < MAX_CRASHES) return (lane.crashes.set(ply, n), false);
    lane.crashes.delete(ply);
    return true;
  }

  /** The lane is done with the ply. */
  private take(lane: Lane, ply: number): void {
    const i = lane.next.indexOf(ply);
    if (i >= 0) lane.next.splice(i, 1);
  }

  /** A lane's half of a ply; with both in (or the multi copy given up), the ply's eval is written. */
  private hold(run: Run, ply: number, role: T.EngineRole, half: Half | null): void {
    const h = run.held.get(ply) ?? {};
    if (role === 'multi') h.multi = half;
    else if (half) h.main = half;
    run.held.set(ply, h);
    if (!h.main || h.multi === undefined) return;
    run.held.delete(ply);
    this.write(run, ply, h.main, h.multi);
  }

  /** Record the ply's deep eval (always replacing the one there) to where its Round is now. Refused (a correction, or
   *  the Round moved between current and Archive): searched again by both lanes, unless the ply is gone. */
  private write(run: Run, ply: number, main: Half, multi: Half | null): void {
    const e = toEval(main.r, ply, main.fen, 'complete', multi?.r ?? null);
    if (!e) {
      jobs.inc({ ...LABELS, outcome: 'empty' }); // an empty search is not searched again
      return this.done(run, ply);
    }
    const record = { ...e, nodes: this.nodes, pass: 2 };
    const target = this.target(run);
    const same = !multi || multi.epoch === main.epoch;
    if (!target || !same || !target.setEval(run.boardId, ply, record, main.epoch)) {
      jobs.inc({ ...LABELS, outcome: 'discarded' });
      const n = target?.board(run.boardId)?.plies.length;
      if (n !== undefined && ply >= n) return this.done(run, ply);
      for (const role of ROLES) {
        const lane = run.lanes[role];
        if (!lane.next.includes(ply)) lane.next = [...lane.next, ply].sort((a, b) => b - a);
        this.startLane(run, lane);
      }
      return;
    }
    jobs.inc({ ...LABELS, outcome: 'recorded' });
    this.record(main, multi, record);
    this.done(run, ply);
  }

  /** Drop a ply from both lanes (it can't be searched). */
  private drop(run: Run, ply: number): void {
    for (const role of ROLES) this.take(run.lanes[role], ply);
    run.held.delete(ply);
    jobs.inc({ ...LABELS, outcome: 'dropped' });
    this.done(run, ply);
  }

  /** The ply leaves the request; the run ends with its last one. */
  private done(run: Run, ply: number): void {
    this.site.deepDone(run.boardId, ply);
    this.opts.onProgress?.();
    if (!this.site.deepRequest(run.boardId)) this.finish(run);
  }

  /** The request ends early: its Round file or Board is gone. */
  private endRun(run: Run, why: string): void {
    console.warn(`deep: request for ${run.boardId} dropped: ${why}`);
    this.site.cancelDeep(run.boardId);
    jobs.inc({ ...LABELS, outcome: 'dropped' });
    this.opts.onProgress?.();
    this.finish(run);
  }

  /** From a lane: the run is over; the next request starts (or the engines quit). */
  private finish(run: Run): void {
    if (run.ended) return;
    run.ended = true; // its lanes start no other search
    void this.serial(async () => {
      if (this.run === run) {
        this.run = null;
        await Promise.all(ROLES.map((r) => this.copies[r].engine?.stop().catch(() => {})));
        this.publish();
      }
      await this.pump();
    });
  }

  private record(main: Half, multi: Half | null, e: T.Eval): void {
    const labels = { ...LABELS, kind: 'complete' };
    jobDuration.observe(labels, main.ms / 1000);
    jobDepth.observe({ ...labels, role: 'main' }, e.depth);
    if (e.multi) jobDepth.observe({ ...labels, role: 'multi' }, e.multi.depth);
    if (main.nps !== null) jobNps.observe({ ...labels, role: 'main' }, main.nps);
    if (multi?.nps != null) jobNps.observe({ ...labels, role: 'multi' }, multi.nps);
    this.samples.push({ ms: main.ms, depth: e.depth, kind: 'complete', pass: 2 });
    if (this.samples.length > TIMING_WINDOW) this.samples.shift();
  }

  private onInfo(role: T.EngineRole, info: UciInfo): void {
    const lane = this.run?.lanes[role];
    const s = lane?.search;
    if (!lane || !s || !info.score || info.score.bound) return;
    const line = toLine(info, s.ply, lane.fen);
    if (!line) return;
    s.lines[info.multipv - 1] = line;
    if (info.multipv === 1) {
      s.depth = line.depth;
      s.nodes = info.nodes ?? s.nodes;
    }
    s.nps = info.nps ?? s.nps;
    this.publish();
  }

  /** The run's lanes as the Viewers see them (null: no run). */
  private publish(): void {
    const run = this.run;
    const lane = (role: T.EngineRole): T.DeepLane | null => {
      const s = run?.lanes[role].search;
      return s ? { ...s, lines: s.lines.filter(Boolean) } : null;
    };
    const deep: T.DeepSearch | null = run && {
      boardId: run.boardId,
      engine: this.copies.main.engine?.name ?? '',
      main: lane('main'),
      multi: lane('multi'),
    };
    if (deep === null && this.site.deepSearch === null) return;
    this.site.setDeepSearch(deep);
  }

  private cancelPendingRestart(role: T.EngineRole): void {
    const c = this.copies[role];
    c.cancelRestart?.();
    c.cancelRestart = null;
  }

  /** Relaunch that copy after its backoff (doubling up to RESTART_MAX_MS); it then resumes its lane. */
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
        const run = this.run;
        if (!c.engine || !run) return;
        run.lanes[role].fresh = true;
        this.startLane(run, run.lanes[role]);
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
      console.error(`deep: ${role} engine launch failed:`, err);
      c.launchFailed = true;
      this.scheduleRestart(role);
    }
  }

  private async launchEngine(role: T.EngineRole): Promise<void> {
    const cfg = this.site.settings.engine ?? this.opts.defaultEngine;
    let started: Engine | undefined;
    try {
      started = await (this.opts.launch ?? ((c) => Engine.start(c.path)))(cfg, role);
      for (const [k, v] of copyOptions({ ...cfg, multiPv: DEEP_MULTI_PV }, role)) started.setOption(k, v);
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
      console.error(`deep: ${role} engine exited (${code ?? signal})`);
      c.engine = null;
      this.scheduleRestart(role);
    });
    c.engine = engine;
  }
}
