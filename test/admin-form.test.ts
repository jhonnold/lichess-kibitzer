import { describe, expect, it } from 'vitest';
import { boardIndex, formatPasses, mergeForms, trackedIds, type EvBlock } from '../shared/admin-form.js';

describe('formatPasses', () => {
  it('shows unset, or each Pass with its budget or off', () => {
    expect(formatPasses(null, [1e6, 1e7, 1e8])).toBe('unset — the Queue is idle');
    expect(formatPasses([true, false, true], [1e6, 1e7, 1e8])).toBe('Pass 1 1M · Pass 2 off · Pass 3 100M');
  });
});

const ev = (tourId: string, boards: [string, number, boolean][] | null): EvBlock => ({
  event: { tourId, name: `Event ${tourId}` },
  round: boards && { boards: boards.map(([id, board, tracked]) => ({ id, board, tracked })) },
});

describe('trackedIds', () => {
  it('lists the Tracked Boards in board order, and nothing without a Round', () => {
    expect(
      trackedIds(
        ev('A', [
          ['a1', 1, true],
          ['a2', 2, false],
          ['a3', 3, true],
        ]),
      ),
    ).toEqual(['a1', 'a3']);
    expect(trackedIds(ev('A', null))).toEqual([]);
  });
});

describe('boardIndex', () => {
  it('maps every Event`s Boards to a number and the Event name; an Event without a Round adds none', () => {
    const idx = boardIndex([
      ev('A', [
        ['a1', 1, true],
        ['a2', 2, false],
      ]),
      ev('B', [['b1', 1, true]]),
      ev('C', null),
    ]);
    expect([...idx]).toEqual([
      ['a1', { board: 1, event: 'Event A' }],
      ['a2', { board: 2, event: 'Event A' }],
      ['b1', { board: 1, event: 'Event B' }],
    ]);
  });
});

describe('mergeForms', () => {
  const e = (t: string, roundId: string | null, topN: number) => ({
    ...ev(t, roundId ? [['x' + t, 1, true]] : null),
    topN,
    round: roundId ? { roundId, boards: [{ id: 'x' + t, board: 1, tracked: true }] } : null,
  });
  const prev = {
    topN: { A: '9', B: '3' },
    checked: { A: ['q'], B: [] as string[] },
    rounds: { A: 'r1', B: 'r1' },
  };
  it('keeps other Events` typed input, resets the acted one, a swapped Round, seeds new, drops removed', () => {
    const m = mergeForms(prev, [e('A', 'r1', 4), e('B', 'r2', 5), e('C', 'r1', 6)], 'A');
    expect(m.topN).toEqual({ A: '4', B: '5', C: '6' });
    expect(m.checked).toEqual({ A: ['xA'], B: ['xB'], C: ['xC'] });
    const k = mergeForms(prev, [e('A', 'r1', 4), e('B', 'r1', 5)], 'C');
    expect(k.topN).toEqual({ A: '9', B: '3' });
    expect(k.checked.A).toEqual(['q']);
    expect(mergeForms(prev, [e('B', 'r1', 5)]).topN).toEqual({ B: '3' });
  });
});
