import type { Eval, PassesOn } from './types.js';

/** The deep Pass: never queued automatically, only for an Admin's deep analysis request, and run only while no Event
 *  is live. */
export const DEEP_PASS = 2;

/** Node budget of each Pass (`go nodes N` with SoftNodes on, on both copies), and the Hash it searches with (MB, after
 *  a `ucinewgame`). Tuned to the known Berserk build: see the search-budgets ADR 0001. */
export type PassNodes = readonly [number, number, number];
export const PASS_NODES: PassNodes = [1_000_000, 10_000_000, 100_000_000];
export const PASS_HASH_MB: readonly [number, number, number] = [8, 64, 512];

/** Deep analysis (its own queue and engines, search-budgets ADR 0002): node budget per ply on each copy, and Hash
 *  (MB). A deep eval records DEEP_NODES as its nodes. */
export const DEEP_NODES = 100_000_000;
export const DEEP_HASH_MB = 512;

/** How far an eval searched, in nodes. An eval recorded before node budgets has only its time: 1 ms counts as 1000
 *  nodes, so the old default Passes (1 s, 10 s, 100 s) map onto the budgets. */
export const nodesOf = (e: Eval): number => e.nodes ?? (e.ms ?? 0) * 1000;

/** The automatic Pass a ply's next search is for; null = none left. Pass 0 is reached by any Complete eval (one
 *  recorded before Passes too); Pass k ≥ 1 by a Complete eval that searched at least its budget. The deep Pass is never
 *  next: it is on demand only. Ply 0 (the start position) gets Pass 0 only. Unset passes: Pass 0 only (the Queue idles
 *  anyway). */
export function nextPass(
  e: Eval | null | undefined,
  ply: number,
  passes: PassesOn | null,
  nodes: PassNodes = PASS_NODES,
): number | null {
  if (e?.kind !== 'complete') return 0;
  if (ply === 0 || !passes) return null;
  for (let k = 1; k < DEEP_PASS; k++) if (passes[k] && nodesOf(e) < nodes[k]!) return k;
  return null;
}

/** The highest Pass a Job may run at: DEEP_PASS while no Event is live, else the one below. */
export const maxPass = (live: boolean): number => (live ? DEEP_PASS - 1 : DEEP_PASS);

/** `{ on: [Pass 2, Pass 3] }` of `PUT /passes` as Passes, or null when malformed. */
export const passesOf = (on: unknown): PassesOn | null =>
  Array.isArray(on) && on.length === 2 && on.every((b) => typeof b === 'boolean') ? [true, on[0], on[1]] : null;

/** 1_000_000 → '1M', 4_200_000 → '4.2M', 300_000 → '300k', 850 → '850'. */
export function formatNodes(n: number): string {
  const [unit, d] = n >= 1e6 ? ['M', 1e6] : n >= 1e3 ? ['k', 1e3] : ['', 1];
  return `${Math.round((n / d) * 10) / 10}${unit}`;
}
