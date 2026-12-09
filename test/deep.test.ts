import { describe, expect, it } from 'vitest';
import { deepAction, deepPlies, deepSearchAt, deepSearched, noLegalMoves } from '../shared/deep.js';
import type { Board, DeepLane, DeepSearch, Eval, Ply } from '../shared/types.js';

const ev = (nodes: number, kind: Eval['kind'] = 'complete'): Eval => ({
  score: { cp: 0 },
  depth: 30,
  kind,
  bestmove: null,
  lines: [],
  nodes,
});
const ply = (uci: string | null, e: Eval | null = null): Ply =>
  ({ move: uci && { uci, san: uci }, at: null, eval: e }) as unknown as Ply;
const board = (moves: string[], evals: (Eval | null)[] = []): Board =>
  ({ id: 'g', plies: [null, ...moves].map((m, i) => ply(m, evals[i] ?? null)), result: '1-0' }) as unknown as Board;
const MATE = ['f2f3', 'e7e5', 'g2g4', 'd8h4']; // fool's mate: no legal moves at the end

describe('deepPlies', () => {
  it('runs last ply first, ply 0 included', () => {
    expect(deepPlies(board(['e2e4', 'e7e5']), 'restart')).toEqual([2, 1, 0]);
  });

  it('skips a final position with no legal moves', () => {
    expect(noLegalMoves(board(MATE))).toBe(true);
    expect(deepPlies(board(MATE), 'restart')).toEqual([3, 2, 1, 0]);
  });

  it('resume: only plies not deep-searched yet; restart: all of them', () => {
    const b = board(['e2e4', 'e7e5'], [ev(1e7), ev(1e8 - 1), ev(1e8)]);
    expect(deepSearched(b, 2)).toBe(true);
    expect(deepSearched(b, 1)).toBe(false);
    expect(deepPlies(b, 'resume')).toEqual([1, 0]);
    expect(deepPlies(b, 'restart')).toEqual([2, 1, 0]);
    expect(deepSearched(board(['e2e4'], [null, ev(1e8, 'provisional')]), 1)).toBe(false);
  });
});

describe('deepAction', () => {
  const none = board(['e2e4', 'e7e5']);
  const part = board(['e2e4', 'e7e5'], [null, null, ev(1e8)]);
  const all = board(['e2e4', 'e7e5'], [ev(1e8), ev(1e8), ev(1e8)]);
  it('offers start, resume or again by what is deep-searched', () => {
    expect(deepAction(none, false, false)).toBe('start');
    expect(deepAction(part, false, false)).toBe('resume');
    expect(deepAction(all, false, false)).toBe('again');
  });
  it('stop while requested; nothing for a Board that can still change', () => {
    expect(deepAction(part, true, false)).toBe('stop');
    expect(deepAction(none, false, true)).toBeNull();
  });
});

describe('deepSearchAt', () => {
  const line = { score: { cp: 5 }, depth: 30, move: 'e2e4', san: 'e4' };
  const lane = (p: number, depth: number): DeepLane => ({
    ply: p,
    depth,
    nps: 1000,
    nodes: 50,
    budget: 100,
    startedAt: 7,
    lines: [{ ...line, depth }],
  });
  const deep = (main: DeepLane | null, multi: DeepLane | null): DeepSearch => ({
    boardId: 'g',
    engine: 'E',
    main,
    multi,
  });

  it('merges both lanes on the same ply', () => {
    expect(deepSearchAt(deep(lane(5, 31), lane(5, 25)), 'g', 5)).toEqual({
      boardId: 'g',
      ply: 5,
      engine: 'E',
      depth: 31,
      nps: 1000,
      lines: [{ ...line, depth: 31 }],
      multi: { depth: 25, nps: 1000, nodes: 50, lines: [{ ...line, depth: 25 }] },
      startedAt: 7,
      tier: 'backfill',
      pass: 2,
      nodes: 50,
      budget: 100,
      deep: true,
    });
  });

  it('shows the one lane on that ply', () => {
    const d = deep(lane(5, 31), lane(6, 25));
    expect(deepSearchAt(d, 'g', 5)?.multi).toBeNull();
    expect(deepSearchAt(d, 'g', 6)).toMatchObject({ depth: 0, lines: [], multi: { depth: 25 } });
  });

  it('is null for another ply, another Board or no deep search', () => {
    expect(deepSearchAt(deep(lane(5, 31), null), 'g', 4)).toBeNull();
    expect(deepSearchAt(deep(lane(5, 31), null), 'h', 5)).toBeNull();
    expect(deepSearchAt(null, 'g', 5)).toBeNull();
  });
});
