import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { basename } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { parseLine, type UciInfo, type UciOption } from './uci-parser.js';

export type SearchLimit = 'infinite' | { movetime: number } | { nodes: number };
export interface SearchOptions {
  hashMb?: number; // sent as `setoption name Hash` before the search, only when it differs from the current size
  newGame?: boolean; // `ucinewgame` + `isready` before the search: no hash or history from earlier searches
}
export interface SearchResult {
  bestmove: string;
  info?: UciInfo; // last unbounded multipv-1 info (v1 Kibitzer reads it)
  lines: UciInfo[]; // per multipv: last unbounded info of this search, ordered by multipv
}
export interface StartOptions {
  args?: string[];
  timeoutMs?: number; // time allowed for `uciok`, default 5000
}
type Events = {
  info: [UciInfo];
  exit: [code: number | null, signal: NodeJS.Signals | null];
};

interface Active {
  resolve: (r: SearchResult) => void;
  reject: (e: Error) => void;
  lines: Map<number, UciInfo>; // multipv -> last unbounded info
  stopSent: boolean;
}

const noop = () => {};

/** One UCI engine process. Commands that must not interleave with a search are queued; stop and quit bypass the queue. */
export class Engine extends EventEmitter<Events> {
  private queue: Promise<unknown> = Promise.resolve();
  private active?: Active;
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private stopGen = 0;
  private lastSearch?: Promise<SearchResult>;
  private hasExited = false;
  private hashMb?: number; // the last Hash sent
  private isPaused = false;

  private constructor(
    private readonly proc: ChildProcess,
    private readonly rl: Interface,
    readonly name: string,
    readonly options: UciOption[],
  ) {
    super();
    rl.on('line', this.onLine);
    proc.on('exit', this.onExit);
  }

  static async start(command: string, opts: StartOptions = {}): Promise<Engine> {
    const ms = opts.timeoutMs ?? 5000;
    const proc = spawn(command, opts.args ?? [], { stdio: ['pipe', 'pipe', 'ignore'] });
    proc.stdin!.on('error', noop);
    proc.on('error', noop);
    const rl = createInterface({ input: proc.stdout! });
    return new Promise<Engine>((resolve, reject) => {
      let name = basename(command);
      const options: UciOption[] = [];
      const cleanup = () => {
        clearTimeout(timer);
        rl.off('line', onLine);
        proc.off('error', onError);
        proc.off('exit', onExit);
      };
      const fail = (err: Error) => {
        cleanup();
        proc.kill('SIGKILL');
        rl.close();
        reject(err);
      };
      const onLine = (line: string) => {
        const m = parseLine(line);
        if (m?.type === 'id') name = m.name;
        else if (m?.type === 'option') options.push(m.option);
        else if (m?.type === 'uciok') {
          cleanup();
          resolve(new Engine(proc, rl, name, options));
        }
      };
      const onError = (e: Error) => fail(e);
      const onExit = () => fail(new Error('engine exited before uciok'));
      const timer = setTimeout(() => fail(new Error(`not a UCI engine: no uciok within ${ms}ms`)), ms);
      rl.on('line', onLine);
      proc.on('error', onError);
      proc.on('exit', onExit);
      proc.stdin!.write('uci\n');
    });
  }

  get exited(): boolean {
    return this.hasExited;
  }

  /** The process id (tests, status). */
  get pid(): number | undefined {
    return this.proc.pid;
  }

  /** Stopped with SIGSTOP (pause()), not yet resumed. */
  get paused(): boolean {
    return this.isPaused;
  }

  /** SIGSTOP: the process stops where it is and uses no CPU. A `go nodes` search loses nothing (its budget counts work,
   *  not time); a `movetime` one would end at once on resume. Commands sent meanwhile wait in the pipe. */
  pause(): void {
    if (this.hasExited || this.isPaused) return;
    this.isPaused = true;
    this.proc.kill('SIGSTOP');
  }

  /** SIGCONT after pause(). */
  resume(): void {
    if (this.hasExited || !this.isPaused) return;
    this.isPaused = false;
    this.proc.kill('SIGCONT');
  }

  /** Queued. No value sends a button-style option. */
  setOption(name: string, value?: string | number | boolean): void {
    if (name === 'Hash' && value !== undefined) this.hashMb = Number(value);
    const cmd = value === undefined ? `setoption name ${name}` : `setoption name ${name} value ${value}`;
    void this.enqueue(async () => this.send(cmd));
  }

  /** Queued. Resolves on `readyok`. */
  isReady(): Promise<void> {
    return this.enqueue(() => this.ready());
  }

  /** Queued. Resolves on `bestmove`. A later `stop()` also stops this search, running or still queued. */
  search(moves: string[], limit: SearchLimit, opts: SearchOptions = {}): Promise<SearchResult> {
    const gen = this.stopGen;
    const p = this.enqueue(async () => {
      if (opts.hashMb !== undefined && opts.hashMb !== this.hashMb) {
        this.hashMb = opts.hashMb;
        this.send(`setoption name Hash value ${opts.hashMb}`);
      }
      if (opts.newGame) {
        this.send('ucinewgame');
        await this.ready();
      }
      return new Promise<SearchResult>((resolve, reject) => {
        this.active = { resolve, reject, lines: new Map(), stopSent: false };
        this.send(moves.length ? `position startpos moves ${moves.join(' ')}` : 'position startpos');
        this.send(goCommand(limit));
        if (this.stopGen !== gen) this.sendStop();
      });
    });
    this.lastSearch = p;
    p.finally(() => {
      if (this.lastSearch === p) this.lastSearch = undefined;
    }).catch(noop);
    return p;
  }

  /** Stops every search enqueued so far (resumes a paused process). Resolves with the last one's result, or undefined if
   *  none. */
  stop(): Promise<SearchResult | undefined> {
    this.stopGen++;
    this.sendStop();
    this.resume();
    return this.lastSearch ?? Promise.resolve(undefined);
  }

  /** Sends `quit` (resumes a paused process); SIGKILLs the process if it has not exited after timeoutMs. */
  quit(timeoutMs = 1000): Promise<void> {
    if (this.hasExited) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const t = setTimeout(() => this.proc.kill('SIGKILL'), timeoutMs);
      this.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      this.send('quit');
      this.resume();
    });
  }

  /** SIGKILLs the process at once, mid-search or paused too (no `quit`). Resolves once it has exited. */
  kill(): Promise<void> {
    if (this.hasExited) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.proc.once('exit', () => resolve());
      this.proc.kill('SIGKILL');
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const p = this.queue.then(() => {
      if (this.hasExited) throw new Error('engine exited');
      return task();
    });
    this.queue = p.catch(noop);
    p.catch(noop);
    return p;
  }

  private ready(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      this.send('isready');
    });
  }

  private send(cmd: string): void {
    if (!this.hasExited && this.proc.stdin?.writable) this.proc.stdin.write(cmd + '\n');
  }

  private sendStop(): void {
    const a = this.active;
    if (a && !a.stopSent) {
      this.send('stop');
      a.stopSent = true;
    }
  }

  private onLine = (line: string) => {
    const m = parseLine(line);
    if (m?.type === 'info' && m.info.score) {
      if (this.active && !m.info.score.bound) this.active.lines.set(m.info.multipv, m.info);
      this.emit('info', m.info);
    } else if (m?.type === 'readyok') {
      this.readyWaiters.shift()?.resolve();
    } else if (m?.type === 'bestmove') {
      const a = this.active;
      this.active = undefined;
      if (!a) return;
      const lines = [...a.lines.values()].sort((x, y) => x.multipv - y.multipv);
      a.resolve({ bestmove: m.move, info: a.lines.get(1), lines });
    }
  };

  private onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    this.hasExited = true;
    this.isPaused = false;
    const err = new Error('engine exited');
    const a = this.active;
    this.active = undefined;
    a?.reject(err);
    for (const w of this.readyWaiters.splice(0)) w.reject(err);
    this.emit('exit', code, signal);
  };
}

function goCommand(limit: SearchLimit): string {
  if (limit === 'infinite') return 'go infinite';
  return 'nodes' in limit ? `go nodes ${limit.nodes}` : `go movetime ${limit.movetime}`;
}

export async function probeEngine(
  command: string,
  opts?: StartOptions,
): Promise<{ name: string; options: UciOption[] }> {
  const e = await Engine.start(command, opts);
  await e.quit();
  return { name: e.name, options: e.options };
}
