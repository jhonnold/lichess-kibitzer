import { Chess } from 'chess.js';
import { DEEP_NODES, nodesOf } from './passes.js';
import type { Board, DeepSearch, SearchInfo } from './types.js';

/** The Board's last position has no legal moves (mate, stalemate): it is never searched. */
export function noLegalMoves(b: Readonly<Board>): boolean {
  const chess = new Chess();
  for (const p of b.plies.slice(1)) {
    const uci = p.move!.uci;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  }
  return chess.moves().length === 0;
}

/** The ply's eval came from a deep search: a Complete eval of at least `nodes` (the deep budget). */
export function deepSearched(b: Readonly<Board>, ply: number, nodes = DEEP_NODES): boolean {
  const e = b.plies[ply]?.eval;
  return e?.kind === 'complete' && nodesOf(e) >= nodes;
}

/** How a deep request picks its plies. restart: every ply (ply 0 included, a final position with no legal moves not);
 *  resume: those of them not deep-searched yet (after a Stop or a crash). */
export type DeepMode = 'restart' | 'resume';

/** The plies a deep request searches, last first (deep analysis runs backwards). */
export function deepPlies(b: Readonly<Board>, mode: DeepMode, nodes = DEEP_NODES): number[] {
  const latest = b.plies.length - 1;
  const out: number[] = [];
  for (let i = latest; i >= 0; i--) {
    if (i === latest && noLegalMoves(b)) continue;
    if (mode === 'resume' && deepSearched(b, i, nodes)) continue;
    out.push(i);
  }
  return out;
}

/** What the Admin's deep button offers for a Board. stop: it has a request; start: nothing deep-searched yet; resume:
 *  partly (resume or restart); again: every ply (restart only); null: the Board can still change (in its Event's
 *  Current Round with no result), so it has no deep analysis. */
export type DeepAction = 'start' | 'resume' | 'again' | 'stop';

export function deepAction(b: Readonly<Board>, requested: boolean, canChange: boolean): DeepAction | null {
  if (requested) return 'stop';
  if (canChange) return null;
  const all = deepPlies(b, 'restart').length;
  const left = deepPlies(b, 'resume').length;
  return left === 0 ? 'again' : left === all ? 'start' : 'resume';
}

/** The deep lanes searching ply `ply` of that Board, as one SearchInfo (main copy: depth, nps, lines; multi copy: the
 *  Lines); null when neither lane is on it. */
export function deepSearchAt(deep: DeepSearch | null | undefined, boardId: string, ply: number): SearchInfo | null {
  if (deep?.boardId !== boardId) return null;
  const main = deep.main?.ply === ply ? deep.main : null;
  const multi = deep.multi?.ply === ply ? deep.multi : null;
  const first = main ?? multi;
  if (!first) return null;
  return {
    boardId,
    ply,
    engine: deep.engine,
    depth: main?.depth ?? 0,
    nps: main?.nps ?? null,
    lines: main?.lines ?? [],
    multi: multi && {
      depth: multi.depth,
      nps: multi.nps,
      lines: multi.lines,
      ...(multi.nodes !== null ? { nodes: multi.nodes } : {}),
    },
    startedAt: first.startedAt,
    tier: 'backfill',
    pass: 2,
    nodes: first.nodes,
    budget: first.budget,
    deep: true,
  };
}
