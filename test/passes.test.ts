import { describe, expect, it } from 'vitest';
import { DEEP_PASS, formatNodes, maxPass, nextPass, nodesOf, PASS_NODES, passesOf } from '../shared/passes.js';
import type { Eval, PassesOn } from '../shared/types.js';

const ev = (kind: Eval['kind'], nodes?: number, ms?: number): Eval => ({
  score: { cp: 0 },
  depth: 20,
  kind,
  bestmove: null,
  lines: [],
  ...(nodes !== undefined && { nodes }),
  ...(ms !== undefined && { ms }),
});

describe('nextPass', () => {
  const on: PassesOn = [true, true, true];
  it('is Pass 0 until a Complete eval, then the first automatic Pass it searched less than', () => {
    expect(PASS_NODES).toEqual([1e6, 1e7, 1e8]);
    expect(nextPass(null, 4, on)).toBe(0);
    expect(nextPass(ev('provisional', 5e7), 4, on)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 4, on)).toBe(1);
    expect(nextPass(ev('complete', 1e7 - 1), 4, on)).toBe(1);
    expect(nextPass(ev('complete', 1e7), 4, on)).toBeNull(); // the deep Pass is on demand only
    expect(nextPass(ev('complete', 1e8), 4, on)).toBeNull();
  });

  it('reads the time of an eval recorded before node budgets: 1 ms = 1000 nodes', () => {
    expect(nodesOf(ev('complete', undefined, 1000))).toBe(1e6);
    expect(nodesOf(ev('complete', 5, 1000))).toBe(5);
    expect(nextPass(ev('complete', undefined, 1000), 4, on)).toBe(1);
    expect(nextPass(ev('complete', undefined, 10_000), 4, on)).toBeNull();
  });

  it('counts a Complete eval recorded before Passes as Pass 0 only', () => {
    expect(nextPass(ev('complete'), 4, on)).toBe(1);
  });

  it('skips a Pass that is off, and takes other budgets', () => {
    expect(nextPass(ev('complete', 1e6), 4, [true, false, true])).toBeNull();
    expect(nextPass(ev('complete', 500), 4, on, [100, 1000, 10_000])).toBe(1);
    expect(nextPass(ev('complete', 1000), 4, on, [100, 1000, 10_000])).toBeNull();
  });

  it('gives the start position Pass 0 only, and only Pass 0 while the Passes are unset', () => {
    expect(nextPass(null, 0, on)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 0, on)).toBeNull();
    expect(nextPass(null, 3, null)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 3, null)).toBeNull();
  });
});

describe('maxPass', () => {
  it('allows the top Pass only while no Event is live', () => {
    expect([maxPass(false), maxPass(true)]).toEqual([DEEP_PASS, DEEP_PASS - 1]);
  });
});

describe('passesOf', () => {
  it('turns Pass 2 and 3 on or off', () => {
    expect(passesOf([true, false])).toEqual([true, true, false]);
    expect(passesOf([false, true])).toEqual([true, false, true]);
  });
  it.each([[null], [[true]], [[true, true, true]], [[1, 0]], ['on']])('%j is refused', (x) =>
    expect(passesOf(x)).toBeNull(),
  );
});

describe('formatNodes', () => {
  it('shows k and M', () => {
    expect([1e6, 4.2e6, 1e8, 300_000, 1500, 850].map(formatNodes)).toEqual([
      '1M',
      '4.2M',
      '100M',
      '300k',
      '1.5k',
      '850',
    ]);
  });
});
