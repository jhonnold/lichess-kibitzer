import { describe, expect, it } from 'vitest';
import {
  DEEP_NODES,
  formatNodes,
  nextPass,
  nodesOf,
  PASS_NODES,
  passesOf,
  POOL_MB,
  processMb,
} from '../shared/passes.js';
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
  const on: PassesOn = [true, true];
  it('is Pass 0 until a Complete eval, then the first automatic Pass it searched less than', () => {
    expect([...PASS_NODES, DEEP_NODES]).toEqual([1e6, 1e7, 1e8]);
    expect(nextPass(null, 4, on)).toBe(0);
    expect(nextPass(ev('provisional', 5e7), 4, on)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 4, on)).toBe(1);
    expect(nextPass(ev('complete', 1e7 - 1), 4, on)).toBe(1);
    expect(nextPass(ev('complete', 1e7), 4, on)).toBeNull(); // deep analysis is no Pass
    expect(nextPass(ev('complete', 1e8), 4, on)).toBeNull(); // a deep eval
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
    expect(nextPass(ev('complete', 1e6), 4, [true, false])).toBeNull();
    expect(nextPass(ev('complete', 500), 4, on, [100, 1000])).toBe(1);
    expect(nextPass(ev('complete', 1000), 4, on, [100, 1000])).toBeNull();
  });

  it('gives the start position Pass 0 only, and only Pass 0 while the Passes are unset', () => {
    expect(nextPass(null, 0, on)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 0, on)).toBeNull();
    expect(nextPass(null, 3, null)).toBe(0);
    expect(nextPass(ev('complete', 1e6), 3, null)).toBeNull();
  });
});

describe('passesOf', () => {
  it('turns Pass 2 on or off', () => {
    expect(passesOf([true])).toEqual([true, true]);
    expect(passesOf([false])).toEqual([true, false]);
  });
  it.each([[null], [[]], [[true, true]], [[1]], ['on']])('%j is refused', (x) => expect(passesOf(x)).toBeNull());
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

describe('processMb', () => {
  it('is ~95 MB plus the Pass Hash: ~206 MB a Pass 0 pair, ~318 MB a Pass 1 pair', () => {
    expect([processMb(0), processMb(1)]).toEqual([103, 159]);
    expect(Math.floor(POOL_MB / (2 * processMb(1)))).toBe(6); // Pass 1 pairs the pool holds
  });
});
