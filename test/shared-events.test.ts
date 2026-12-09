import { describe, expect, it } from 'vitest';
import type { ArchiveEvent, ArchiveRound } from '../shared/archive.js';
import {
  dateSpan,
  defaultTopN,
  gameOrder,
  homeGroups,
  liveMenu,
  prevNextGame,
  roundOptions,
  unknownTour,
} from '../shared/events.js';
import type { Board, EventSummary, Snapshot } from '../shared/types.js';

describe('defaultTopN', () => {
  it('shares DEFAULT_TOP_N between the registered Events, at least 1', () => {
    expect([1, 2, 3, 8, 9].map(defaultTopN)).toEqual([8, 4, 2, 1, 1]);
    expect(defaultTopN(0)).toBe(8);
  });
});

describe('unknownTour', () => {
  const snap = { events: [{ tourId: 'abcdefgh' }] } as unknown as Snapshot;
  it('is false before a snapshot and for the Primary route', () => {
    expect(unknownTour(null, 'abcdefgh')).toBe(false);
    expect(unknownTour(snap, null)).toBe(false);
  });
  it('is true only for an Event the snapshot does not list', () => {
    expect(unknownTour(snap, 'abcdefgh')).toBe(false);
    expect(unknownTour(snap, 'zzzzzzzz')).toBe(true);
  });
});

const ev = (tourId: string, over: Partial<EventSummary>): EventSummary => ({
  tourId,
  name: `Event ${tourId}`,
  primary: false,
  round: null,
  live: false,
  tracked: 0,
  boards: 0,
  done: false,
  top: [],
  ...over,
});
const round = { roundId: 'rrrrrrr1', name: 'Round 3', startsAt: 5000 };
const noon = (d: string) => Date.parse(`${d}T12:00:00Z`);
const aRound = (tourId: string, roundId: string, name: string, startsAt: number | null, over = {}): ArchiveRound => ({
  tourId,
  roundId,
  name,
  startsAt,
  boards: 10,
  outcomes: { finished: 10, unfinished: 0, notPlayed: 0 },
  ...over,
});

describe('homeGroups: following', () => {
  it('over: every game of the Current Round has a result, unless a Tracked game is still live', () => {
    const { following } = homeGroups(
      [ev('aaaaaaaa', { round, boards: 1, done: true }), ev('bbbbbbbb', { round, boards: 1, done: true, live: true })],
      null,
    );
    expect(following.map((c) => [c.state, c.startsAt])).toEqual([
      ['over', null],
      ['live', null],
    ]);
  });
  it('live, upcoming (with startsAt) and idle, in registration order', () => {
    const { following } = homeGroups(
      [
        ev('bbbbbbbb', { round, live: true, tracked: 4, boards: 6, primary: true }),
        ev('aaaaaaaa', { round, tracked: 2, boards: 2 }),
        ev('cccccccc', {}),
      ],
      null,
    );
    expect(following.map((c) => [c.tourId, c.state, c.round, c.games, c.startsAt, c.tracked, c.primary])).toEqual([
      ['bbbbbbbb', 'live', 'Round 3', 6, null, 4, true],
      ['aaaaaaaa', 'upcoming', 'Round 3', 2, 5000, 2, false],
      ['cccccccc', 'idle', null, 0, null, 0, false],
    ]);
    expect(following.map((c) => [c.overview, c.past, c.pastHref])).toEqual([
      ['#/e/bbbbbbbb/round', 0, null],
      ['#/e/aaaaaaaa/round', 0, null],
      [null, 0, null],
    ]);
  });
  it('no Current Round: next, finished or idle; the overview is then the newest past Round', () => {
    const next = { name: 'Round 4', startsAt: 9000 };
    const index: ArchiveEvent[] = [
      {
        tourId: 'aaaaaaaa',
        name: 'A',
        rounds: [aRound('aaaaaaaa', 'AAAAAAA1', 'Round 1', 1), aRound('aaaaaaaa', 'AAAAAAA2', 'Round 2', 2)],
      },
    ];
    const { following } = homeGroups(
      [
        ev('aaaaaaaa', { next, finished: false }),
        ev('bbbbbbbb', { next: null, finished: true }),
        ev('cccccccc', { next: null, finished: false }),
        ev('dddddddd', {}),
        ev('eeeeeeee', { round, next, finished: false }), // a Current Round wins
      ],
      index,
    );
    expect(following.map((c) => [c.state, c.next, c.polled, c.overview])).toEqual([
      ['next', next, true, '#/e/aaaaaaaa/r/AAAAAAA2'],
      ['finished', null, true, null],
      ['idle', null, true, null],
      ['idle', null, false, null],
      ['upcoming', null, true, '#/e/eeeeeeee/round'],
    ]);
    expect([following[0].past, following[0].pastHref]).toEqual([2, '#/e/aaaaaaaa/r/AAAAAAA2']);
  });
  it('top games: short names, the eval (the result once over), the last move number, a link to the Board', () => {
    const top = [
      { board: 1, white: 'Gukesh D', black: 'Sindarov, Javokhir', result: '*' as const, ply: 31, score: { cp: 23 } },
      { board: 2, white: 'A B', black: 'C D', result: '1/2-1/2' as const, ply: 60, score: { cp: 0 } },
      { board: 4, white: 'E', black: 'F', result: '*' as const, ply: 0, score: null },
    ];
    const [c] = homeGroups([ev('aaaaaaaa', { round, live: true, top })], null).following;
    expect(c.top).toEqual([
      { board: 1, players: 'Gukesh – Sindarov', eval: '+0.23', move: '16.', href: '#/e/aaaaaaaa/board/1' },
      { board: 2, players: 'B – D', eval: '½-½', move: '30…', href: '#/e/aaaaaaaa/board/2' },
      { board: 4, players: 'E – F', eval: '', move: '', href: '#/e/aaaaaaaa/board/4' },
    ]);
  });
});

describe('homeGroups: past events', () => {
  it('archived Events not followed, with their Round count, dates and newest Round', () => {
    const index: ArchiveEvent[] = [
      { tourId: 'aaaaaaaa', name: 'Followed', rounds: [aRound('aaaaaaaa', 'AAAAAAA1', 'R1', 1)] },
      {
        tourId: 'bbbbbbbb',
        name: 'Norway Chess 2026',
        rounds: [
          aRound('bbbbbbbb', 'BBBBBBB1', 'Round 1', noon('2026-05-25')),
          aRound('bbbbbbbb', 'BBBBBBB2', 'Round 10', noon('2026-06-05')),
        ],
      },
      { tourId: 'cccccccc', name: 'One', rounds: [aRound('cccccccc', 'CCCCCCC1', 'Final', null)] },
      {
        tourId: 'dddddddd',
        name: 'Undated last',
        rounds: [
          aRound('dddddddd', 'DDDDDDD1', 'R1', noon('2026-03-28')),
          aRound('dddddddd', 'DDDDDDD2', 'R2', noon('2026-04-15')),
          aRound('dddddddd', 'DDDDDDD3', 'R3', null), // undated: last in the index, left out of the span
        ],
      },
    ];
    expect(homeGroups([ev('aaaaaaaa', {})], index).past).toEqual([
      {
        tourId: 'bbbbbbbb',
        name: 'Norway Chess 2026',
        rounds: '2 rounds',
        dates: '25 May – 5 Jun 2026',
        href: '#/e/bbbbbbbb/r/BBBBBBB2',
      },
      { tourId: 'cccccccc', name: 'One', rounds: '1 round', dates: '', href: '#/e/cccccccc/r/CCCCCCC1' },
      {
        tourId: 'dddddddd',
        name: 'Undated last',
        rounds: '3 rounds',
        dates: '28 Mar – 15 Apr 2026',
        href: '#/e/dddddddd/r/DDDDDDD3',
      },
    ]);
  });
  it('dateSpan: one day, one year, across years', () => {
    expect(dateSpan(noon('2026-06-05'), noon('2026-06-05'))).toBe('5 Jun 2026');
    expect(dateSpan(noon('2025-12-28'), noon('2026-01-05'))).toBe('28 Dec 2025 – 5 Jan 2026');
    expect(dateSpan(null, noon('2026-06-05'))).toBe('5 Jun 2026');
    expect(dateSpan(null, null)).toBe('');
  });
});

describe('liveMenu', () => {
  it('the live Events only, the current one ticked; a 1-game Round names its pairing', () => {
    const top = [
      { board: 1, white: 'Gukesh D', black: 'Sindarov, Javokhir', result: '*' as const, ply: 3, score: null },
    ];
    const items = liveMenu(
      [
        ev('aaaaaaaa', { round: { ...round, name: 'Game 10' }, live: true, boards: 1, top }),
        ev('bbbbbbbb', { round, live: false, boards: 5 }),
        ev('cccccccc', { round: { ...round, name: 'Round 9' }, live: true, boards: 5, top }),
      ],
      'aaaaaaaa',
    );
    expect(items).toEqual([
      { tourId: 'aaaaaaaa', name: 'Event aaaaaaaa', detail: 'Game 10 · 1 game · Gukesh–Sindarov', current: true },
      { tourId: 'cccccccc', name: 'Event cccccccc', detail: 'Round 9 · 5 games', current: false },
    ]);
    expect(liveMenu([ev('aaaaaaaa', {})], null)).toEqual([]);
  });
});

describe('roundOptions', () => {
  const T = 'aaaaaaaa';
  const archived: ArchiveEvent = {
    tourId: T,
    name: 'WCC',
    rounds: [
      aRound(T, 'GAME0008', 'Game 8', noon('2026-12-03'), {
        boards: 1,
        game: { white: 'Sindarov, J', black: 'Gukesh D', result: '1-0' },
      }),
      aRound(T, 'GAME0009', 'Game 9', noon('2026-12-04'), {
        boards: 1,
        game: { white: 'Gukesh D', black: 'Sindarov, J', result: '1/2-1/2' },
      }),
    ],
  };
  const live = ev(T, {
    round: { roundId: 'GAME0010', name: 'Game 10', startsAt: noon('2026-12-06') },
    live: true,
    boards: 1,
  });
  it('the Current Round first, then the past ones newest first; Game view links a 1-game Round to its game', () => {
    expect(roundOptions(T, live, archived, null, true)).toEqual([
      {
        roundId: 'GAME0010',
        name: 'Game 10',
        meta: '6 Dec · in progress',
        chip: { text: 'LIVE', live: true },
        href: `#/e/${T}`,
        selected: true,
      },
      {
        roundId: 'GAME0009',
        name: 'Game 9',
        meta: '4 Dec · Gukesh ½-½ Sindarov',
        chip: { text: '½-½', live: false },
        href: `#/e/${T}/r/GAME0009/board/1`,
        selected: false,
      },
      {
        roundId: 'GAME0008',
        name: 'Game 8',
        meta: '3 Dec · Sindarov 1-0 Gukesh',
        chip: { text: '1-0', live: false },
        href: `#/e/${T}/r/GAME0008/board/1`,
        selected: false,
      },
    ]);
  });
  it('Overview links; a past Round selected; a Current Round not live; no summary (not followed)', () => {
    const opts = roundOptions(T, { ...live, live: false }, archived, 'GAME0008', false);
    expect(opts.map((o) => [o.href, o.selected, o.chip, o.meta])).toEqual([
      [`#/e/${T}/round`, false, null, '6 Dec · 1 game'],
      [`#/e/${T}/r/GAME0009`, false, { text: '½-½', live: false }, '4 Dec · Gukesh ½-½ Sindarov'],
      [`#/e/${T}/r/GAME0008`, true, { text: '1-0', live: false }, '3 Dec · Sindarov 1-0 Gukesh'],
    ]);
    const many = { ...archived, rounds: [aRound(T, 'ROUND001', 'Round 1', null)] };
    expect(roundOptions(T, null, many, 'ROUND001', true)).toEqual([
      {
        roundId: 'ROUND001',
        name: 'Round 1',
        meta: '10 games',
        chip: null,
        href: `#/e/${T}/r/ROUND001`,
        selected: true,
      },
    ]);
  });
});

describe('prevNextGame', () => {
  const b = (board: number, tracked: boolean) => ({ board, tracked }) as Board;
  const boards = [b(1, false), b(2, true), b(3, true), b(4, false)];
  it('steps through the Tracked games first, then the others; null at either end or for a missing Board', () => {
    expect(gameOrder(boards).map((x) => x.board)).toEqual([2, 3, 1, 4]);
    expect(prevNextGame(boards, 2)).toEqual({ prev: null, next: 3 });
    expect(prevNextGame(boards, 3)).toEqual({ prev: 2, next: 1 });
    expect(prevNextGame(boards, 4)).toEqual({ prev: 1, next: null });
    expect(prevNextGame(boards, 9)).toEqual({ prev: null, next: null });
  });
});
