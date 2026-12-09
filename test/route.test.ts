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
  resolveRoute,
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

describe('parseHash', () => {
  it.each(['', '#', '#/'])('%j is the Viewer, default Board', (h) => expect(parseHash(h)).toEqual(viewer(null)));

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
  ])('%j falls back to the default Board', (h) => expect(parseHash(h)).toEqual(viewer(null)));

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

  it('#/round is the overview, with or without a query; #/roundx is the default Board', () => {
    expect(parseHash(ROUND_HASH)).toEqual({ route: { page: 'round', tourId: null, roundId: null }, params: {} });
    expect(parseHash('#/round?chrome=0')).toEqual({
      route: { page: 'round', tourId: null, roundId: null },
      params: { chrome: '0' },
    });
    expect(parseHash('#/roundx')).toEqual(viewer(null));
  });

  it('#/archive is the list, with a query; bad ids and shapes fall back to it', () => {
    expect(parseHash('#/archive')).toEqual({ route: { page: 'archive' }, params: {} });
    expect(parseHash('#/archive?x=1')).toEqual({ route: { page: 'archive' }, params: { x: '1' } });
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
      expect(parseHash(`#/archive/${bad}`).route).toEqual({ page: 'archive' });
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
      expect(parseHash(`#/e/${T}/${bad}`).route).toEqual(viewer(null).route);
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
  ])('%j falls back to the default Board of the Primary', (h) => expect(parseHash(h)).toEqual(viewer(null)));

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
    expect(parseHash(homeHash(t)).route).toEqual({ page: 'viewer', tourId: t, roundId: null, board: null, ply: null });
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

  it('backHash: the last Board of this stream tour, else the Event home', () => {
    expect(backHash({ tour: T, board: 3 }, T)).toBe(`#/e/${T}/board/3`);
    expect(backHash({ tour: null, board: 3 }, null)).toBe('#/board/3');
    expect(backHash({ tour: 'zzzzzzzz', board: 3 }, T)).toBe(`#/e/${T}`);
    expect(backHash({ tour: T, board: 3 }, null)).toBe('#/');
    expect(backHash({ tour: T, board: null }, T)).toBe(`#/e/${T}`);
    expect(backHash(null, null)).toBe('#/');
    // several Events: the Primary's `#/` is the list, so a Board link instead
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

describe('navLinks', () => {
  const at = (hash: string) => parseHash(hash).route;

  it('puts each route in its section; a past Round is in the Archive', () => {
    expect(['#/', '#/board/3/12', '#/round', '#/archive', '#/admin'].map((h) => tabOf(at(h)))).toEqual([
      'board',
      'board',
      'round',
      'archive',
      'admin',
    ]);
    expect(tabOf(at(`#/e/${T}/r/ABCDEFGH/board/2`), true)).toBe('archive');
    expect(tabOf(at(`#/e/${T}/r/ABCDEFGH/board/2`), false)).toBe('board');
  });

  it('marks the current section and keeps the streaming params on Board and Round only', () => {
    const links = navLinks(at('#/round?flip=1'), '#/board/2?flip=1', '?flip=1');
    expect(links).toEqual([
      { tab: 'board', label: 'Board', href: '#/board/2?flip=1', current: false },
      { tab: 'round', label: 'Round', href: '#/round?flip=1', key: 'o', current: true },
      { tab: 'archive', label: 'Archive', href: '#/archive', current: false },
      { tab: 'admin', label: 'Admin', href: '#/admin', current: false },
    ]);
  });

  it('Round link follows the Event; tabs of e-routes', () => {
    const links = navLinks(at(`#/e/${T}/round?flip=1`), `#/e/${T}/board/2?flip=1`, '?flip=1', T);
    expect(links[0].href).toBe(`#/e/${T}/board/2?flip=1`);
    expect(links[1]).toEqual({ tab: 'round', label: 'Round', href: `#/e/${T}/round?flip=1`, key: 'o', current: true });
    expect(tabOf(at(`#/e/${T}/board/2`))).toBe('board');
    expect(tabOf(at(`#/e/${T}/round`))).toBe('round');
  });
});

describe('resolveRoute', () => {
  const res = (h: string, n: number) => resolveRoute(parseHash(h), n);
  it('bare #/ is the Events list only with more than one Event', () => {
    expect([0, 1].map((n) => res('#/', n).page)).toEqual(['viewer', 'viewer']);
    expect(res('#/', 2)).toEqual({ page: 'events' });
    expect(res('#/?flip=1', 2)).toEqual({ page: 'events' });
  });
  it('a latched decision beats the live Event count', () => {
    expect(resolveRoute(parseHash('#/'), 2, false)).toEqual(viewer(null).route);
    expect(resolveRoute(parseHash('#/'), 1, true)).toEqual({ page: 'events' });
    expect(resolveRoute(parseHash('#/board/1'), 1, true)).toEqual(parseHash('#/board/1').route);
  });
  it('#/?chrome=0 stays on the Primary Viewer', () => expect(res('#/?chrome=0', 2)).toEqual(viewer(null).route));
  it('other routes are unchanged', () => {
    for (const h of ['#/board/1', `#/e/${T}`, `#/e/${T}/round`, '#/round', '#/admin', '#/archive'])
      expect(res(h, 2)).toEqual(parseHash(h).route);
  });
  it('the events page is its own section and has no stream Event', () => {
    expect(tabOf({ page: 'events' })).toBe('events');
    expect(routeTour({ page: 'events' })).toBeUndefined();
    expect(overviewToggle({ page: 'events' }, '#/board/1', '')).toBeNull();
  });
});

describe('navLinks multi, switchHref', () => {
  it('multi adds an Events link first, keeping the streaming params', () => {
    const links = navLinks({ page: 'events' }, '#/board/2?flip=1', '?flip=1', null, true);
    expect(links).toHaveLength(5);
    expect(links[0]).toEqual({ tab: 'events', label: 'Events', href: '#/?flip=1', current: true });
    expect(navLinks({ page: 'events' }, '#/', '')).toHaveLength(4);
  });
  it('switchHref: the round page stays on the round page, others go to the Event home', () => {
    const at = (h: string) => parseHash(h).route;
    expect(switchHref(at(`#/e/${T}/round`), 'bcdefghi', '?q=1')).toBe('#/e/bcdefghi/round?q=1');
    expect(switchHref(at(`#/e/${T}/board/3/7`), 'bcdefghi', '?q=1')).toBe('#/e/bcdefghi?q=1');
    expect(switchHref(at('#/admin'), 'bcdefghi', '')).toBe('#/e/bcdefghi');
  });
});
