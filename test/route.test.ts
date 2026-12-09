import { describe, expect, it } from 'vitest';
import type { EventSummary } from '../shared/types.js';
import {
  boardHref,
  eventRoundHash,
  isPast,
  overviewHref,
  backHash,
  boardHash,
  homeHash,
  layoutOf,
  navLinks,
  overviewToggle,
  parseHash,
  ROUND_HASH,
  roundHash,
  routeTour,
  switchHref,
  tabOf,
} from '../shared/route.js';

const T = 'abcdefgh';

const viewer = (board: number | null, ply: number | null = null) => ({
  route: { page: 'viewer', tourId: null, roundId: null, board, ply },
  params: {},
});

const home = { route: { page: 'events' }, params: {} };

describe('parseHash', () => {
  it.each(['', '#', '#/'])('%j is the Events page', (h) => expect(parseHash(h)).toEqual(home));

  it('reads the Board number', () => expect(parseHash('#/board/3')).toEqual(viewer(3)));

  it.each([
    '#/board/0',
    '#/board/-1',
    '#/board/x',
    '#/board/03',
    '#/foo',
    '#/3/12',
    '#/board/3/012',
    '#/board/3/-1',
    '#/board/3/1/2',
  ])('%j falls back to the Events page', (h) => expect(parseHash(h)).toEqual(home));

  it('reads a ply after the Board, 0 included', () => {
    expect(parseHash('#/board/3/12')).toEqual(viewer(3, 12));
    expect(parseHash('#/board/3/0')).toEqual(viewer(3, 0));
    expect(parseHash('#/board/3/12?chrome=0').route).toEqual({
      page: 'viewer',
      tourId: null,
      roundId: null,
      board: 3,
      ply: 12,
    });
  });

  it('#/admin is the Admin page, with or without a query', () => {
    expect(parseHash('#/admin')).toEqual({ route: { page: 'admin' }, params: {} });
    expect(parseHash('#/admin?x=1')).toEqual({ route: { page: 'admin' }, params: { x: '1' } });
  });

  it('puts the query in params', () => {
    expect(parseHash('#/board/2?chrome=0&x=1')).toEqual({
      route: { page: 'viewer', tourId: null, roundId: null, board: 2, ply: null },
      params: { chrome: '0', x: '1' },
    });
  });

  it('#/round is the overview, with or without a query; #/roundx is the Events page', () => {
    expect(parseHash(ROUND_HASH)).toEqual({ route: { page: 'round', tourId: null, roundId: null }, params: {} });
    expect(parseHash('#/round?chrome=0')).toEqual({
      route: { page: 'round', tourId: null, roundId: null },
      params: { chrome: '0' },
    });
    expect(parseHash('#/roundx')).toEqual(home);
  });

  it('#/archive redirects to the Events page, the query kept; bad ids and shapes too', () => {
    expect(parseHash('#/archive')).toEqual({ ...home, redirect: '#/' });
    expect(parseHash('#/archive?x=1')).toEqual({ ...home, params: { x: '1' }, redirect: '#/?x=1' });
    for (const bad of [
      'abc/ABCDEFG1',
      '../abcdefgh',
      'abcdefghi/ABCDEFG1',
      'abcdefgh/ABCDEFG1/board/0',
      'abcdefgh/ABCDEFG1/x',
      'abcdefgh/ABCDEFG1/board/1/2/3',
      'abcdefgh/ABCDEFG1/board/1/012',
      'abcdefgh/ABCDEFG1/ply/3',
      '',
    ])
      expect(parseHash(`#/archive/${bad}`)).toEqual({ ...home, redirect: '#/' });
  });

  it('#/archive/T/R[/board/n[/ply]] resolves to that Round, and redirects to #/e/T/r/R…, the query kept', () => {
    expect(parseHash('#/archive/abcdefgh/ABCDEFG1')).toEqual({
      route: { page: 'round', tourId: 'abcdefgh', roundId: 'ABCDEFG1' },
      params: {},
      redirect: '#/e/abcdefgh/r/ABCDEFG1',
    });
    expect(parseHash('#/archive/abcdefgh/ABCDEFG1/board/3?x=1')).toEqual({
      route: { page: 'viewer', tourId: 'abcdefgh', roundId: 'ABCDEFG1', board: 3, ply: null },
      params: { x: '1' },
      redirect: '#/e/abcdefgh/r/ABCDEFG1/board/3?x=1',
    });
    expect(parseHash('#/archive/abcdefgh/ABCDEFG1/board/2/0').redirect).toBe('#/e/abcdefgh/r/ABCDEFG1/board/2/0');
  });

  it('#/e/T/r/R is that Round overview, /board/n[/ply] its Viewer', () => {
    expect(parseHash(`#/e/${T}/r/ABCDEFG1`).route).toEqual({ page: 'round', tourId: T, roundId: 'ABCDEFG1' });
    expect(parseHash(`#/e/${T}/r/ABCDEFG1/board/2/3?chrome=0`)).toEqual({
      route: { page: 'viewer', tourId: T, roundId: 'ABCDEFG1', board: 2, ply: 3 },
      params: { chrome: '0' },
    });
    for (const bad of ['r/abc', 'r/ABCDEFG1/round', 'r/ABCDEFG1/board/0', 'r/', 'r/ABCDEFG1/x'])
      expect(parseHash(`#/e/${T}/${bad}`).route).toEqual(home.route);
  });

  it('eventRoundHash, with and without a Board; parse round-trips', () => {
    expect(eventRoundHash(T, 'ABCDEFG1')).toBe(`#/e/${T}/r/ABCDEFG1`);
    expect(eventRoundHash(T, 'ABCDEFG1', 2)).toBe(`#/e/${T}/r/ABCDEFG1/board/2`);
    expect(eventRoundHash(T, 'ABCDEFG1', 3, 12)).toBe(`#/e/${T}/r/ABCDEFG1/board/3/12`);
    expect(parseHash(eventRoundHash(T, 'ABCDEFG1', 3, 0)).route).toEqual({
      page: 'viewer',
      tourId: T,
      roundId: 'ABCDEFG1',
      board: 3,
      ply: 0,
    });
  });

  it('boardHref and overviewHref: the named Round, else the live forms', () => {
    const named = { tourId: T, roundId: 'ABCDEFG1' };
    expect(boardHref(named, 2, 5)).toBe(`#/e/${T}/r/ABCDEFG1/board/2/5`);
    expect(boardHref({ tourId: T, roundId: null }, 2)).toBe(`#/e/${T}/board/2`);
    expect(boardHref({ tourId: null, roundId: null }, 2)).toBe('#/board/2');
    expect(overviewHref(named)).toBe(`#/e/${T}/r/ABCDEFG1`);
    expect(overviewHref({ tourId: null, roundId: null })).toBe('#/round');
  });

  it('boardHash, with and without a ply', () => {
    expect(boardHash(3)).toBe('#/board/3');
    expect(boardHash(3, 12)).toBe('#/board/3/12');
    expect(boardHash(3, 0)).toBe('#/board/3/0');
  });

  it('#/e/T is that Event, its default Board; /board/n[/ply] and /round too', () => {
    const v = (board: number | null, ply: number | null = null) => ({
      page: 'viewer',
      tourId: T,
      roundId: null,
      board,
      ply,
    });
    expect(parseHash(`#/e/${T}`).route).toEqual(v(null));
    expect(parseHash(`#/e/${T}/board/3`).route).toEqual(v(3));
    expect(parseHash(`#/e/${T}/board/3/0`).route).toEqual(v(3, 0));
    expect(parseHash(`#/e/${T}/board/3/12?chrome=0`)).toEqual({ route: v(3, 12), params: { chrome: '0' } });
    expect(parseHash(`#/e/${T}/round?flip=1`)).toEqual({
      route: { page: 'round', tourId: T, roundId: null },
      params: { flip: '1' },
    });
  });

  it.each([
    '#/e/',
    '#/e/abc',
    '#/e/abcdefghi/round',
    '#/e/../round',
    `#/e/${T}/board/0`,
    `#/e/${T}/roundx`,
    `#/e/${T}/round/1`,
    `#/e/${T}/board/3/012`,
    `#/e/${T}/x`,
  ])('%j falls back to the Events page', (h) => expect(parseHash(h)).toEqual(home));

  it('#/?chrome=0 (and an unknown form with it) stays on the Primary Viewer, its default Board', () => {
    expect(parseHash('#/?chrome=0')).toEqual({ ...viewer(null), params: { chrome: '0' } });
    expect(parseHash('#/archive?chrome=0')).toEqual({
      ...viewer(null),
      params: { chrome: '0' },
      redirect: '#/?chrome=0',
    });
    expect(parseHash('#/?flip=1').route).toEqual({ page: 'events' });
  });

  it('boardHash, roundHash and homeHash with an Event; null keeps the old form', () => {
    expect(boardHash(3, undefined, T)).toBe(`#/e/${T}/board/3`);
    expect(boardHash(3, 12, T)).toBe(`#/e/${T}/board/3/12`);
    expect(boardHash(3, 0, T)).toBe(`#/e/${T}/board/3/0`);
    expect(roundHash(null)).toBe(ROUND_HASH);
    expect(roundHash(T)).toBe(`#/e/${T}/round`);
    expect(homeHash(null)).toBe('#/');
    expect(homeHash(T)).toBe(`#/e/${T}`);
  });

  it.each([null, T])('parse(build) round-trips tourId %j (null stays the old form)', (t) => {
    expect(parseHash(boardHash(3, 12, t)).route).toEqual({
      page: 'viewer',
      tourId: t,
      roundId: null,
      board: 3,
      ply: 12,
    });
    expect(parseHash(boardHash(3, undefined, t)).route).toEqual({
      page: 'viewer',
      tourId: t,
      roundId: null,
      board: 3,
      ply: null,
    });
    expect(parseHash(roundHash(t)).route).toEqual({ page: 'round', tourId: t, roundId: null });
    expect(parseHash(homeHash(t)).route).toEqual(
      t === null ? { page: 'events' } : { page: 'viewer', tourId: t, roundId: null, board: null, ply: null },
    );
    expect(boardHash(3, 12, t).includes('/e/')).toBe(t !== null);
  });
});

describe('stream tour and back links', () => {
  const at = (hash: string) => parseHash(hash).route;

  it('routeTour: live routes carry their tourId (null kept), other pages keep the stream', () => {
    expect(routeTour(at('#/board/1'))).toBeNull();
    expect(routeTour(at('#/round'))).toBeNull();
    expect(routeTour(at(`#/e/${T}/board/1`))).toBe(T);
    expect(routeTour(at(`#/e/${T}/round`))).toBe(T);
    expect(routeTour(at('#/admin'))).toBeUndefined();
    expect(routeTour(at('#/archive'))).toBeUndefined();
    expect(routeTour(at('#/archive/abcdefgh/ABCDEFG1/board/2'), true)).toBeUndefined(); // a past Round
    expect(routeTour(at(`#/e/${T}/r/ABCDEFG1/board/2`), false)).toBe(T); // its Event's Current Round
  });

  it('backHash: the last Board of this stream tour, else the Event home (the Primary: its first Board)', () => {
    expect(backHash({ tour: T, board: 3 }, T)).toBe(`#/e/${T}/board/3`);
    expect(backHash({ tour: null, board: 3 }, null)).toBe('#/board/3');
    expect(backHash({ tour: 'zzzzzzzz', board: 3 }, T)).toBe(`#/e/${T}`);
    expect(backHash({ tour: T, board: 3 }, null)).toBe('#/board/1');
    expect(backHash({ tour: T, board: null }, T)).toBe(`#/e/${T}`);
    expect(backHash(null, null)).toBe('#/board/1');
    // the Primary's `#/` is the Events page, so a Board link instead
    expect(backHash(null, null, 2)).toBe('#/board/2');
    expect(backHash({ tour: null, board: null }, null, 1)).toBe('#/board/1');
    expect(backHash({ tour: null, board: 3 }, null, 1)).toBe('#/board/3');
    expect(backHash(null, T, 2)).toBe(`#/e/${T}`);
  });

  it("isPast: a named Round other than its Event's Current Round, or of an Event not followed", () => {
    const ev = { tourId: T, round: { roundId: 'CURRENT1' } } as EventSummary;
    expect(isPast(at(`#/e/${T}/r/CURRENT1/board/2`), [ev])).toBe(false);
    expect(isPast(at(`#/e/${T}/r/PASTRND1`), [ev])).toBe(true);
    expect(isPast(at(`#/e/zzzzzzzz/r/CURRENT1`), [ev])).toBe(true);
    expect(isPast(at(`#/e/${T}/board/2`), [])).toBe(false);
    expect(isPast(at('#/admin'), [])).toBe(false);
  });

  it('backHash in a named Round: the last Board seen there, else its first Board', () => {
    expect(backHash({ tour: T, round: 'ABCDEFG1', board: 4 }, T, 1, 'ABCDEFG1')).toBe(`#/e/${T}/r/ABCDEFG1/board/4`);
    expect(backHash({ tour: T, round: null, board: 4 }, T, 2, 'ABCDEFG1')).toBe(`#/e/${T}/r/ABCDEFG1/board/2`);
    expect(backHash(null, T, null, 'ABCDEFG1')).toBe(`#/e/${T}/r/ABCDEFG1/board/1`);
    expect(backHash({ tour: T, round: 'ABCDEFG1', board: 4 }, T)).toBe(`#/e/${T}`); // a live page: not that Board
  });

  it('overviewToggle: viewer -> its Round overview, round -> back, others nothing', () => {
    expect(overviewToggle(at(`#/e/${T}/r/ABCDEFG1/board/2`), '', '?q=1')).toBe(`#/e/${T}/r/ABCDEFG1?q=1`);
    const back = `#/e/${T}/board/2?q=1`;
    expect(overviewToggle(at(`#/e/${T}/board/2`), back, '?q=1')).toBe(`#/e/${T}/round?q=1`);
    expect(overviewToggle(at('#/board/2'), '#/board/2?q=1', '?q=1')).toBe('#/round?q=1');
    expect(overviewToggle(at(`#/e/${T}/round?q=1`), back, '?q=1')).toBe(back);
    expect(overviewToggle(at('#/admin'), back, '')).toBeNull();
    expect(overviewToggle(at('#/archive'), back, '')).toBeNull();
  });
});

describe('layoutOf', () => {
  const defaults = { chrome: true, panel: true, arrows: null, flip: null, transparent: false };

  it('defaults', () => expect(layoutOf({})).toEqual(defaults));

  it.each([
    [{ chrome: '0' }, { chrome: false }],
    [{ panel: '0' }, { panel: false }],
    [{ arrows: '0' }, { arrows: 'off' }],
    [{ arrows: '1' }, { arrows: 'on' }],
    [{ arrows: 'evals' }, { arrows: 'evals' }],
    [{ flip: '1' }, { flip: true }],
    [{ flip: '0' }, { flip: false }],
    [{ bg: 'transparent' }, { transparent: true }],
  ])('%j', (params, change) => expect(layoutOf(params)).toEqual({ ...defaults, ...change }));

  it('other values are the defaults', () =>
    expect(layoutOf({ chrome: '1', panel: 'x', arrows: 'x', flip: '2', bg: 'red' })).toEqual(defaults));
});

describe('navLinks, tabOf, switchHref', () => {
  const at = (hash: string) => parseHash(hash).route;

  it('puts each route in its section', () => {
    expect(['#/', '#/board/3/12', '#/round', '#/archive', '#/admin'].map((h) => tabOf(at(h)))).toEqual([
      'events',
      'board',
      'round',
      'events',
      'admin',
    ]);
    expect(tabOf(at(`#/e/${T}/r/ABCDEFGH/board/2`))).toBe('board');
    expect(tabOf(at(`#/e/${T}/r/ABCDEFGH`))).toBe('round');
  });

  it('Events, Overview, Game, Admin: marks the current one; Events keeps the streaming params, Admin drops them', () => {
    const links = navLinks(at('#/round?flip=1'), '#/board/2?flip=1', '#/round?flip=1', '?flip=1');
    expect(links).toEqual([
      { tab: 'events', label: 'Events', href: '#/?flip=1', current: false },
      { tab: 'round', label: 'Overview', href: '#/round?flip=1', key: 'o', current: true },
      { tab: 'board', label: 'Game', href: '#/board/2?flip=1', key: 'o', current: false },
      { tab: 'admin', label: 'Admin', href: '#/admin', current: false },
    ]);
    expect(navLinks({ page: 'events' }, '#/board/1', '#/round', '')[0].current).toBe(true);
  });

  it('the events page has no stream Event and no overview toggle', () => {
    expect(routeTour({ page: 'events' })).toBeUndefined();
    expect(overviewToggle({ page: 'events' }, '#/board/1', '')).toBeNull();
  });

  it('switchHref: the round page stays on the round page, others go to the Event home', () => {
    const at = (h: string) => parseHash(h).route;
    expect(switchHref(at(`#/e/${T}/round`), 'bcdefghi', '?q=1')).toBe('#/e/bcdefghi/round?q=1');
    expect(switchHref(at(`#/e/${T}/board/3/7`), 'bcdefghi', '?q=1')).toBe('#/e/bcdefghi?q=1');
    expect(switchHref(at('#/admin'), 'bcdefghi', '')).toBe('#/e/bcdefghi');
  });
});
