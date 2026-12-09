import { Chess } from 'chess.js';
import type { Score } from '../shared/accuracy.js';
import type * as T from '../shared/types.js';
import type { SearchResult } from './engine/engine.js';
import type { UciInfo, UciScore } from './engine/uci-parser.js';

/** UCI score (side to move at position `ply`) → White POV. Mate 0 = no eval (mated / stalemated). */
export function toScore(s: UciScore, ply: number): Score | null {
  const sign = ply % 2 === 0 ? 1 : -1;
  if (s.unit === 'mate') return s.value === 0 ? null : { mate: sign * s.value };
  return { cp: sign * s.value };
}

/** PV in UCI → SAN from `fen`; stops at the first illegal move. */
export function pvToSan(fen: string, pv: string[]): string[] {
  const chess = new Chess(fen);
  const san: string[] = [];
  for (const m of pv) {
    try {
      san.push(chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san);
    } catch {
      break;
    }
  }
  return san;
}

export const toLine = (i: UciInfo, ply: number, fen: string): T.PvLine | null => {
  const score = i.score && toScore(i.score, ply);
  return score ? { score, depth: i.depth ?? 0, move: i.pv[0] ?? '', san: pvToSan(fen, i.pv) } : null;
};

export const toLines = (r: SearchResult, ply: number, fen: string) => r.lines.flatMap((l) => toLine(l, ply, fen) ?? []);

/** From the main copy's search `r` and the multi copy's `multi` (null: none). null when `r` has no scored line. */
export function toEval(
  r: SearchResult,
  ply: number,
  fen: string,
  kind: T.EvalKind,
  multi: SearchResult | null = null,
): T.Eval | null {
  const lines = toLines(r, ply, fen);
  if (!lines.length) return null;
  const others = multi ? toLines(multi, ply, fen) : [];
  return {
    score: lines[0].score,
    depth: lines[0].depth,
    kind,
    bestmove: r.bestmove === '(none)' ? null : r.bestmove,
    lines,
    multi: others.length ? multiLines(others, multi?.info?.nodes) : null,
  };
}

const multiLines = (lines: T.PvLine[], nodes: number | null | undefined): T.MultiLines => ({
  depth: lines[0].depth,
  lines,
  ...(nodes != null ? { nodes } : {}),
});

/** A Provisional eval from a search's lines so far (main copy's `lines`, multi copy's `others`), for a paused search.
 *  null when there is no main line yet. multiNodes: the multi copy's nodes so far. */
export function evalOfLines(
  lines: T.PvLine[],
  others: T.PvLine[] = [],
  multiNodes: number | null = null,
): T.Eval | null {
  if (!lines.length) return null;
  return {
    score: lines[0].score,
    depth: lines[0].depth,
    kind: 'provisional',
    bestmove: lines[0].move || null,
    lines,
    multi: others.length ? multiLines(others, multiNodes) : null,
  };
}
