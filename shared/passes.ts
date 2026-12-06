import type { Eval, PassesOn } from './types.js';

/** Node budget of each Pass (`go nodes N` with SoftNodes on, on both copies), and the Hash it searches with (MB, after
 *  a `ucinewgame`). Tuned to the known Berserk build: see the search-budgets ADR 0001. */
export type PassNodes = readonly [number, number];
export const PASS_NODES: PassNodes = [1_000_000, 10_000_000];
export const PASS_HASH_MB: readonly [number, number] = [8, 64];

/** Memory of one engine process searching a Pass: ~95 MB private plus its Hash (measured at Hash 16 with net 0048,
 *  1024 wide: each process copies the weights; only the net embedded in the binary is shared). The live pool (running and paused Jobs, 2 processes each) is held under POOL_MB: ~2.6 GB is left for it on the
 *  4 GiB host (search-budgets ADR 0002). Estimates, not RSS. */
export const PROCESS_MB = 95;
export const POOL_MB = 2048;
export const processMb = (pass: number): number => PROCESS_MB + (PASS_HASH_MB[pass] ?? 0);

/** Deep analysis (its own queue and engines, search-budgets ADR 0002): node budget per ply on each copy, and Hash
 *  (MB). A deep eval records DEEP_NODES as its nodes. */
export const DEEP_NODES = 100_000_000;
export const DEEP_HASH_MB = 512;

/** How far an eval searched, in nodes. An eval recorded before node budgets has only its time: 1 ms counts as 1000
 *  nodes, so the old default Passes (1 s, 10 s, 100 s) map onto the budgets (and DEEP_NODES). */
export const nodesOf = (e: Eval): number => e.nodes ?? (e.ms ?? 0) * 1000;

/** The Pass a ply's next search is for; null = none left. Pass 0 is reached by any Complete eval (one recorded before
 *  Passes too); Pass k ≥ 1 by a Complete eval that searched at least its budget (a deep eval reaches every Pass). Ply 0
 *  (the start position) gets Pass 0 only. Unset passes: Pass 0 only (the Queue idles anyway). */
export function nextPass(
  e: Eval | null | undefined,
  ply: number,
  passes: PassesOn | null,
  nodes: PassNodes = PASS_NODES,
): number | null {
  if (e?.kind !== 'complete') return 0;
  if (ply === 0 || !passes) return null;
  for (let k = 1; k < nodes.length; k++) if (passes[k] && nodesOf(e) < nodes[k]!) return k;
  return null;
}

/** `{ on: [Pass 2] }` of `PUT /passes` as Passes, or null when malformed. */
export const passesOf = (on: unknown): PassesOn | null =>
  Array.isArray(on) && on.length === 1 && typeof on[0] === 'boolean' ? [true, on[0]] : null;

/** 1_000_000 → '1M', 4_200_000 → '4.2M', 300_000 → '300k', 850 → '850'. */
export function formatNodes(n: number): string {
  const [unit, d] = n >= 1e6 ? ['M', 1e6] : n >= 1e3 ? ['k', 1e3] : ['', 1];
  return `${Math.round((n / d) * 10) / 10}${unit}`;
}
