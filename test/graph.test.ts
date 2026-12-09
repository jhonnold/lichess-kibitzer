import { describe, expect, it } from 'vitest';
import type { Mark, Score } from '../shared/accuracy.js';
import { evalSeries, graphScale, graphTicks, moveTicks, plotValue, plyLabel } from '../shared/graph.js';
import type { Ply } from '../shared/types.js';

const cp = (n: number): Score => ({ cp: n });
const ply = (score: Score | null, san: string | null = null, kind: 'provisional' | 'complete' = 'complete'): Ply => ({
  move: san === null ? null : { san, uci: 'e2e4', clock: null },
  at: null,
  eval: score === null ? null : { score, depth: 1, kind, bestmove: null, lines: [] },
});

describe('graphScale', () => {
  it('min(10, max(1, ceil(max |eval|))) in pawns', () => {
    expect(graphScale([])).toBe(1);
    expect(graphScale([cp(30), cp(-20), null])).toBe(1);
    expect(graphScale([cp(100)])).toBe(1);
    expect(graphScale([cp(101)])).toBe(2);
    expect(graphScale([cp(20), cp(304), cp(-150)])).toBe(4);
    expect(graphScale([cp(-950)])).toBe(10);
    expect(graphScale([cp(2400)])).toBe(10);
  });

  it('leaves mates out', () => {
    expect(graphScale([cp(250), { mate: 3 }, { mate: -1 }])).toBe(3);
    expect(graphScale([{ mate: 2 }])).toBe(1);
  });
});

describe('plotValue', () => {
  it('clamps to ±scale; a mate plots at the edge on its side', () => {
    expect(plotValue(cp(150), 4)).toBe(1.5);
    expect(plotValue(cp(-1200), 10)).toBe(-10);
    expect(plotValue(cp(700), 4)).toBe(4);
    expect(plotValue({ mate: 3 }, 4)).toBe(4);
    expect(plotValue({ mate: -2 }, 4)).toBe(-4);
  });
});

describe('evalSeries', () => {
  it("the main engine's score per ply in pawns, gaps for no eval, Provisional flagged", () => {
    const s = evalSeries([ply(cp(0), null, 'provisional'), ply(cp(304)), ply(null)], null);
    expect(s.scale).toBe(4);
    expect(s.plot).toEqual([0, 3.04, null]);
    expect(s.scores).toEqual([cp(0), cp(304), null]);
    expect(s.provisional).toEqual([true, false, false]);
  });

  it('the Live score stands in for the current position (and counts for the scale)', () => {
    const s = evalSeries([ply(cp(20)), ply(null)], cp(-512));
    expect(s.scale).toBe(6);
    expect(s.plot).toEqual([0.2, -5.12]);
    expect(evalSeries([ply(cp(20)), ply(null)], { mate: -3 }).plot).toEqual([0.2, -1]);
  });
});

describe('graphTicks', () => {
  it('±scale, ±scale/2 and 0, top to bottom', () => {
    expect(graphTicks(4).map((t) => t.label)).toEqual(['+4', '+2', '0', '−2', '−4']);
    expect(graphTicks(3).map((t) => [t.value, t.label])).toEqual([
      [3, '+3'],
      [1.5, '+1.5'],
      [0, '0'],
      [-1.5, '−1.5'],
      [-3, '−3'],
    ]);
  });
});

describe('moveTicks', () => {
  it("every 10 moves, at White's move", () => {
    expect(moveTicks(18)).toEqual([]);
    expect(moveTicks(19)).toEqual([{ ply: 19, label: '10' }]);
    expect(moveTicks(60).map((t) => t.label)).toEqual(['10', '20', '30']);
  });
});

describe('plyLabel', () => {
  const plies = [ply(cp(20)), ply(cp(25), 'e4'), ply(cp(304), 'fxg6')];
  const marks: (Mark | null)[] = [null, null, 'blunder'];

  it('move number, SAN, mark glyph and eval', () => {
    expect(plyLabel(plies, marks, 2, cp(304))).toBe('1… fxg6?? +3.04');
    expect(plyLabel(plies, marks, 1, cp(0))).toBe('1. e4 0.00');
    expect(plyLabel(plies, marks, 0, cp(20))).toBe('Start +0.20');
    expect(plyLabel(plies, marks, 1, null)).toBe('1. e4');
  });
});
