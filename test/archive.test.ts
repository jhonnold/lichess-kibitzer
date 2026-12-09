import { describe, expect, it } from 'vitest';
import {
  archiveIndex,
  archiveSnapshot,
  deepInRound,
  isLichessId,
  roundMeta,
  withDeep,
  type RoundMeta,
} from '../shared/archive.js';
import type { Board, Round, SearchInfo, Snapshot, DeepSearch } from '../shared/types.js';
import { archivedResult, viewerMessage } from '../shared/viewer.js';

describe('isLichessId', () => {
  it('accepts exactly 8 alphanumerics', () => {
    expect(isLichessId('L3MX2oE3')).toBe(true);
    for (const bad of ['abcdefg', 'abcdefghi', '..', '........', 'a-b_cdef', 'abcdefg/', 'ABCDEFGé', 'abcdefg\n', ''])
      expect(isLichessId(bad)).toBe(false);
  });
});

describe('roundMeta', () => {
  it('counts every Board, Tracked or not, split by outcome', () => {
    const r = {
      tourId: 'T',
      roundId: 'R',
      name: 'Round 1',
      eventName: 'E',
      startsAt: 3,
      boards: [
        { tracked: true, result: '1-0', plies: [{}, {}] },
        { tracked: false, result: '*', plies: [{}] },
        { tracked: true, result: '*', plies: [{}, {}] },
        { tracked: true, result: '*', plies: [{}] },
      ],
    } as Round;
    expect(roundMeta(r)).toEqual({
      tourId: 'T',
      roundId: 'R',
      name: 'Round 1',
      eventName: 'E',
      startsAt: 3,
      boards: 4,
      outcomes: { finished: 1, unfinished: 1, notPlayed: 2 },
    });
  });
  it('a 1-Board Round carries its game (names and result)', () => {
    const r = {
      tourId: 'T',
      roundId: 'R',
      name: 'Game 9',
      eventName: 'E',
      startsAt: null,
      boards: [{ white: { name: 'Gukesh D' }, black: { name: 'Sindarov, J' }, result: '1/2-1/2', plies: [{}, {}] }],
    } as Round;
    expect(roundMeta(r).game).toEqual({ white: 'Gukesh D', black: 'Sindarov, J', result: '1/2-1/2' });
  });
});

describe('archiveIndex', () => {
  const m = (tourId: string, roundId: string, name: string, startsAt: number | null, eventName = 'Ev'): RoundMeta => ({
    tourId,
    roundId,
    name,
    eventName,
    startsAt,
    boards: 4,
    outcomes: { finished: 4, unfinished: 0, notPlayed: 0 },
  });

  it('drops the Current Round and groups the rest by Event', () => {
    const out = archiveIndex(
      [m('T', 'R1', 'Round 1', 1), m('T', 'R2', 'Round 2', 2), m('T', 'R3', 'Round 3', 3)],
      [{ tourId: 'T', roundId: 'R3' }],
    );
    expect(out).toEqual([
      {
        tourId: 'T',
        name: 'Ev',
        rounds: [
          { tourId: 'T', roundId: 'R1', name: 'Round 1', startsAt: 1, boards: 4, outcomes: m('', '', '', 0).outcomes },
          { tourId: 'T', roundId: 'R2', name: 'Round 2', startsAt: 2, boards: 4, outcomes: m('', '', '', 0).outcomes },
        ],
      },
    ]);
  });

  it('orders Rounds by start (null last), then numerically by name', () => {
    const [e] = archiveIndex(
      [m('T', 'a', 'Round 10', 5), m('T', 'b', 'Round 2', 5), m('T', 'c', 'X', null), m('T', 'd', 'Y', 1)],
      [],
    );
    expect(e.rounds.map((r) => r.roundId)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('orders Events newest first (null last), naming them from the last Round, else the tourId', () => {
    const out = archiveIndex(
      [
        m('A', 'a1', 'R', 10, 'Old'),
        m('B', 'b1', 'R', 20, ''),
        m('B', 'b2', 'R', 30, 'New'),
        m('C', 'c1', 'R', null, ''),
      ],
      [],
    );
    expect(out.map((e) => [e.tourId, e.name])).toEqual([
      ['B', 'New'],
      ['A', 'Old'],
      ['C', 'C'],
    ]);
  });

  it('omits an Event whose only Round is current', () => {
    expect(archiveIndex([m('T', 'R', 'Round 1', 1)], [{ tourId: 'T', roundId: 'R' }])).toEqual([]);
  });

  it('drops every current Round of several Events', () => {
    const out = archiveIndex(
      [m('A', 'a1', 'R', 1), m('A', 'a2', 'R', 2), m('B', 'b1', 'R', 3), m('B', 'b2', 'R', 4)],
      [
        { tourId: 'A', roundId: 'a2' },
        { tourId: 'B', roundId: 'b2' },
      ],
    );
    expect(out.map((e) => [e.tourId, e.rounds.map((r) => r.roundId)])).toEqual([
      ['B', ['b1']],
      ['A', ['a1']],
    ]);
  });
});

describe('archiveSnapshot', () => {
  const round = (boards: Board[]): Round => ({
    tourId: 'T',
    roundId: 'R',
    name: 'Round 1',
    eventName: 'Event',
    startsAt: 1,
    boards,
  });
  const b = (result: Board['result'], moves: number): Board =>
    ({ result, plies: Array.from({ length: moves + 1 }, () => ({ move: null, at: null, eval: null })) }) as Board;

  it('wraps the Round with no live state', () => {
    const r = round([b('1-0', 3)]);
    expect(archiveSnapshot(r)).toEqual({
      events: [],
      event: { tourId: 'T', name: 'Event', link: '' },
      round: r,
      search: null,
      deepSearch: null,
      queue: { current: [], backfill: 0, deferred: [], deep: [] },
      stream: null,
    });
    expect(archiveSnapshot({ ...r, eventName: '' }).event?.name).toBe('T');
  });

  it('feeds viewerMessage: null with Boards, "no pairings yet" without', () => {
    expect(viewerMessage(archiveSnapshot(round([b('*', 2)])))).toBeNull();
    expect(viewerMessage(archiveSnapshot(round([])))).toBe('Event · Round 1 · no pairings yet');
  });

  it('archivedResult: result, unfinished, or not played', () => {
    expect(archivedResult(b('1/2-1/2', 30))).toBe('½-½');
    expect(archivedResult(b('*', 12))).toBe('unfinished');
    expect(archivedResult(b('*', 0))).toBe('not played');
  });
});

describe('deep analysis of an archived Round', () => {
  const round = { tourId: 'T', roundId: 'R', boards: [{ id: 'a' }, { id: 'b' }] } as Round;
  const EMPTY = { current: [], backfill: 0, deferred: [], deep: [] };
  const deep = (...ids: string[]) => ids.map((boardId) => ({ boardId, left: 2, total: 5 }));
  const search = (boardId: string) => ({ boardId, ply: 3, pass: 0, depth: 20 }) as SearchInfo;
  const deepSearch = (boardId: string) => ({ boardId, engine: 'E', main: null, multi: null }) as DeepSearch;
  const live = (d = deep('b', 'x'), s: SearchInfo | null = null, ds: DeepSearch | null = null) =>
    ({
      ...archiveSnapshot({ ...round, boards: [] }),
      search: s,
      deepSearch: ds,
      queue: { ...EMPTY, deep: d },
    }) as Snapshot;

  it('deepInRound: a deep request is for one of its Boards (refetch while so)', () => {
    expect(deepInRound(deep('x', 'b'), round)).toBe(true);
    expect(deepInRound(deep('x'), round)).toBe(false);
    expect(deepInRound([], round)).toBe(false);
    expect(deepInRound(undefined, round)).toBe(false);
    expect(deepInRound(deep('a'), null)).toBe(false); // not loaded yet
  });

  it("withDeep: its Boards' deep requests and the deep search of one of them; else the same object", () => {
    const snap = archiveSnapshot(round);
    expect(withDeep(snap, null)).toBe(snap);
    expect(withDeep(snap, live(deep('x'), search('a')))).toBe(snap); // a live Job's search is not shown
    expect(withDeep(snap, live())).toEqual({ ...snap, queue: { ...EMPTY, deep: deep('b') } });
    expect(withDeep(snap, live(deep('x'), null, deepSearch('a'))).deepSearch).toEqual(deepSearch('a'));
    expect(withDeep(snap, live(deep('x'), null, deepSearch('x'))).deepSearch).toBeNull(); // another Round's Board
    const merged = withDeep(snap, live());
    expect(withDeep(merged, live([]))).toEqual(snap); // the request ended: back to none
  });
});
