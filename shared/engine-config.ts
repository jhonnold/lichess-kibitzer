import type { EngineConfig, EngineRole } from './types.js';

/** UCI options the Kibitzer sets itself, never from the shared EngineConfig.options: Threads 1 and SoftNodes on at
 *  launch, Hash per search (from its Pass), MultiPV per copy. */
export const COPY_OPTIONS: readonly string[] = ['Threads', 'Hash', 'MultiPV', 'SoftNodes'];
export const DEFAULT_MULTI_PV = 5;
export const MAX_MULTI_PV = 256;
/** Deep analysis's multi copy: fixed, whatever the Lines setting (search-budgets ADR 0002). */
export const DEEP_MULTI_PV = 5;

/** A config with the multi copy at MultiPV `multiPv`. */
export const engineConfig = (
  path: string,
  options: Record<string, string> = {},
  multiPv = DEFAULT_MULTI_PV,
): EngineConfig => ({ path, options, multiPv });

const int = (s: string | undefined, min: number, fallback: number): number => {
  const n = Number(s);
  return Number.isInteger(n) && n >= min ? n : fallback;
};

type Saved =
  | EngineConfig
  | { path: string; options: Record<string, string>; multi: { multiPv: number } } // per-copy Threads/Hash (v5)
  | { path: string; options: Record<string, string> }; // before per-copy settings: MultiPV among the options

/** A saved config in the current shape: per-copy Threads and Hash are dropped (both are fixed now), and a MultiPV among
 *  the options of a config saved before per-copy settings becomes the multi copy's (only when 2 or more). */
export function migrateEngine(cfg: Saved): EngineConfig {
  if ('multiPv' in cfg) return cfg;
  if ('multi' in cfg) return { path: cfg.path, options: cfg.options, multiPv: cfg.multi.multiPv };
  const options = Object.fromEntries(Object.entries(cfg.options).filter(([k]) => !COPY_OPTIONS.includes(k)));
  return { path: cfg.path, options, multiPv: int(cfg.options.MultiPV, 2, DEFAULT_MULTI_PV) };
}

/** What one copy sends after `uci`, in order: the shared options, then Threads 1 and SoftNodes on, then MultiPV last
 *  (1 for main), so a shared option can never change them. Hash is not sent: each search sets its Pass's. */
export function copyOptions(cfg: EngineConfig, role: EngineRole): [string, string][] {
  return [
    ...Object.entries(cfg.options).filter(([k]) => !COPY_OPTIONS.includes(k)),
    ['Threads', '1'],
    ['SoftNodes', 'true'],
    ['MultiPV', String(role === 'main' ? 1 : cfg.multiPv)],
  ];
}
