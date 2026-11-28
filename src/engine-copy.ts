import type { Engine } from './engine/engine.js';

export const RESTART_MIN_MS = 1000;
export const RESTART_MAX_MS = 60_000;

/** null: no engine wanted. */
export type EngineState = 'up' | 'restarting' | null;

/** One copy of the engine binary: its process (null: down or not wanted) and its own restart backoff. */
export interface Copy {
  engine: Engine | null;
  backoff: number;
  restarts: number; // relaunches scheduled since process start
  cancelRestart: (() => void) | null;
  launchFailed: boolean;
}
export const newCopy = (): Copy => ({
  engine: null,
  backoff: RESTART_MIN_MS,
  restarts: 0,
  cancelRestart: null,
  launchFailed: false,
});

export const timeout = (ms: number, fn: () => void) => {
  const h = setTimeout(fn, ms);
  h.unref();
  return () => clearTimeout(h);
};
