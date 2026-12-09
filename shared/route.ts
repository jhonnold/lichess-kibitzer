import { isLichessId } from './archive.js';
import type { EventSummary } from './types.js';

/**
 * Parsed location.hash. `ply` is a deep link to a move (`#/board/3/12`). `tourId` null (no `/e/T`) = the Primary,
 * whichever it is: OBS sources sit on `#/board/n`, `#/round` and `#/`. `roundId`: a Round named in the hash
 * (`#/e/T/r/R…`; only with a tourId), live or past (see isPast); null = the Event's Current Round, whichever it is.
 */
export type Route =
  | { page: 'viewer'; tourId: string | null; roundId: string | null; board: number | null; ply: number | null }
  | { page: 'round'; tourId: string | null; roundId: string | null }
  | { page: 'events' } // the Events list: never parsed, only from resolveRoute
  | { page: 'admin' }
  | { page: 'archive' };

/** params: the query inside the hash (`#/board/2?chrome=0` → { chrome: '0' }). redirect: the hash to replace an old
 *  form with (`#/archive/T/R…` → `#/e/T/r/R…`, the query kept). */
export interface ParsedHash {
  route: Route;
  params: Record<string, string>;
  redirect?: string;
}

const BOARD = String.raw`\/board\/([1-9]\d*)(?:\/(0|[1-9]\d*))?`;
const num = (s: string | undefined) => (s ? Number(s) : null);
const PRIMARY = { page: 'viewer', tourId: null, roundId: null, board: null, ply: null } as const;

/** Anything unrecognised is the Viewer's default Board (under /archive: the Archive list). */
export function parseHash(hash: string): ParsedHash {
  const [path, ...rest] = hash.replace(/^#/, '').split('?');
  const query = rest.length ? `?${rest.join('?')}` : '';
  const params = Object.fromEntries(new URLSearchParams(rest.join('?')));
  if (path === '/admin') return { route: { page: 'admin' }, params };
  if (path === '/round') return { route: { page: 'round', tourId: null, roundId: null }, params };
  if (path.startsWith('/e/')) {
    const e = new RegExp(String.raw`^\/e\/([^/]+)(?:\/r\/([^/]+))?(?:\/(round)|${BOARD})?$`).exec(path);
    if (!e || !isLichessId(e[1]) || (e[2] !== undefined && !isLichessId(e[2])) || (e[2] && e[3]))
      return { route: PRIMARY, params };
    const [tourId, roundId] = [e[1], e[2] ?? null];
    // `#/e/T/r/R` is that Round's overview; `#/e/T` the Current Round's default Board
    if (e[3] || (roundId && !e[4])) return { route: { page: 'round', tourId, roundId }, params };
    return { route: { page: 'viewer', tourId, roundId, board: num(e[4]), ply: num(e[5]) }, params };
  }
  if (path === '/archive' || path.startsWith('/archive/')) {
    const m = new RegExp(String.raw`^\/archive\/([^/]+)\/([^/]+)(?:${BOARD})?$`).exec(path);
    if (m && isLichessId(m[1]) && isLichessId(m[2])) {
      const [tourId, roundId, board, ply] = [m[1], m[2], num(m[3]), num(m[4])];
      return {
        route: board === null ? { page: 'round', tourId, roundId } : { page: 'viewer', tourId, roundId, board, ply },
        params,
        redirect: eventRoundHash(tourId, roundId, board ?? undefined, ply ?? undefined) + query,
      };
    }
    return { route: { page: 'archive' }, params };
  }
  const m = new RegExp(String.raw`^${BOARD}$`).exec(path);
  return { route: { ...PRIMARY, board: num(m?.[1]), ply: num(m?.[2]) }, params };
}

/** A route that names a Round (`#/e/T/r/R…`) other than its Event's Current Round, or of an Event not followed: shown
 *  from the Archive. `events`: every followed Event (site-wide). */
export function isPast(route: Route, events: readonly EventSummary[]): boolean {
  if ((route.page !== 'viewer' && route.page !== 'round') || route.roundId === null) return false;
  const { tourId, roundId } = route;
  return !events.some((e) => e.tourId === tourId && e.round?.roundId === roundId);
}

/**
 * The route to render: bare `#/` is the Events list when more than one Event is registered, unless the hash says
 * ?chrome=0 (OBS sources sit on `#/?chrome=0` and stay on the Primary). `list`: the decision latched for this
 * navigation (null = not decided yet: fall back to `events`), so an Event added later does not swap a Viewer for the list.
 */
export function resolveRoute(p: ParsedHash, events: number, list: boolean | null = null): Route {
  const r = p.route;
  const bare = r.page === 'viewer' && r.tourId === null && r.roundId === null && r.board === null && r.ply === null;
  return bare && (list ?? events > 1) && p.params.chrome !== '0' ? { page: 'events' } : r;
}

const plyPart = (ply?: number) => (ply === undefined ? '' : `/${ply}`);
const evPart = (t: string | null) => (t === null ? '' : `/e/${t}`);
/** '#/e/T/board/n[/p]'; tourId null = the old form (the Primary). */
export const boardHash = (n: number, ply?: number, tourId: string | null = null): string =>
  `#${evPart(tourId)}/board/${n}${plyPart(ply)}`;
export const roundHash = (tourId: string | null = null): string => `#${evPart(tourId)}/round`;
/** An Event's default Board: '#/e/T' | '#/'. */
export const homeHash = (tourId: string | null): string => (tourId === null ? '#/' : `#/e/${tourId}`);
export const ROUND_HASH = roundHash(null);
/** '#/e/T/r/R' (overview of that Round, live or past) or '#/e/T/r/R/board/n[/ply]' (Viewer). */
export const eventRoundHash = (tourId: string, roundId: string, board?: number, ply?: number): string =>
  `#/e/${tourId}/r/${roundId}${board === undefined ? '' : `/board/${board}${plyPart(ply)}`}`;

/** Where a page is: an Event (null = the Primary) and, when the hash names one, a Round. */
export interface RoundRef {
  tourId: string | null;
  roundId: string | null;
}
export const refOf = (r: Route): RoundRef | null =>
  r.page === 'viewer' || r.page === 'round' ? { tourId: r.tourId, roundId: r.roundId } : null;
/** Board n (at ply) of that Round: the `#/e/T/r/R/board/n` form when the Round is named, else the live forms. */
export const boardHref = (at: RoundRef, n: number, ply?: number): string =>
  at.roundId !== null && at.tourId !== null
    ? eventRoundHash(at.tourId, at.roundId, n, ply)
    : boardHash(n, ply, at.tourId);
/** That Round's overview. */
export const overviewHref = (at: RoundRef): string =>
  at.roundId !== null && at.tourId !== null ? eventRoundHash(at.tourId, at.roundId) : roundHash(at.tourId);

/** The stream's Event for an Event-scoped route; undefined = a page not tied to a followed Event's Current Round (an
 *  Admin page, a past Round: keep the current stream). `past`: isPast of the route. */
export const routeTour = (r: Route, past = false): string | null | undefined =>
  (r.page === 'viewer' || r.page === 'round') && !past ? r.tourId : undefined;
/** Last Board seen, with where it was seen (round null: on the live forms, under that stream tour). */
export interface LastBoard {
  tour: string | null;
  round?: string | null;
  board: number | null;
}
/**
 * `back` target (Board tab, `o` from the overview) for a page at `at`: the last Board if seen there, else the Event's
 * home; in a named Round (at.round), its `first` Board. The Primary's home is bare `#/`, which is the Events list when
 * several Events are followed: `first` (a Board of the Primary, given only then) makes it a Board link instead.
 */
export function backHash(
  last: LastBoard | null,
  tour: string | null,
  first: number | null = null,
  round: string | null = null,
): string {
  const seen = last && last.tour === tour && (last.round ?? null) === round && last.board !== null ? last.board : null;
  if (round !== null && tour !== null) return eventRoundHash(tour, round, seen ?? first ?? 1);
  return seen !== null
    ? boardHash(seen, undefined, tour)
    : tour === null && first !== null
      ? boardHash(first)
      : homeHash(tour);
}
/** `o`: viewer -> its Round's overview; round -> back (it already has the query); else null. */
export function overviewToggle(route: Route, back: string, query: string): string | null {
  if (route.page === 'viewer') return overviewHref(route) + query;
  if (route.page === 'round') return back;
  return null;
}
export const ARCHIVE_HASH = '#/archive';

/** Engine arrows: off, on (shade only), or on with eval tags on their destination squares. */
export type ArrowsMode = 'off' | 'on' | 'evals';

/** Streaming layout, from the hash query (`#/board/1?chrome=0&bg=transparent`). */
export interface Layout {
  chrome: boolean; // ?chrome=0 hides everything but the board, bars and panel
  panel: boolean; // ?panel=0 hides the side panel
  arrows: ArrowsMode | null; // ?arrows=0|1|evals overrides the stored preference (not written)
  flip: boolean | null; // ?flip=1|0 overrides the stored flip (not written)
  transparent: boolean; // ?bg=transparent
}

export function layoutOf(params: Record<string, string>): Layout {
  const on = (v: string | undefined) => (v === '1' ? true : v === '0' ? false : null);
  return {
    chrome: params.chrome !== '0',
    panel: params.panel !== '0',
    arrows: params.arrows === 'evals' ? 'evals' : params.arrows === '1' ? 'on' : params.arrows === '0' ? 'off' : null,
    flip: on(params.flip),
    transparent: params.bg === 'transparent',
  };
}

/** The top-level sections: the app bar's tabs (≥700px) and the phone tab bar. */
export type Tab = 'events' | 'board' | 'round' | 'archive' | 'admin';
export interface NavLink {
  tab: Tab;
  label: string;
  href: string;
  key?: string; // keyboard shortcut shown next to the label
  current: boolean;
}
export const ADMIN_HASH = '#/admin';

/** Which section a route belongs to: a past Round (`past`: isPast of the route) is in the Archive. */
export function tabOf(route: Route, past = false): Tab {
  if (past) return 'archive';
  if (route.page === 'viewer') return 'board';
  return route.page;
}

/** Switcher target for Event `tourId`: the round page stays on the round page, anything else goes to its home. */
export const switchHref = (route: Route, tourId: string, query: string): string =>
  (route.page === 'round' ? roundHash(tourId) : homeHash(tourId)) + query;

/**
 * Links to each section. board: the live Viewer hash to go back to (the last Board seen). Events (only when `multi`:
 * more than one Event), Board and Round keep the streaming params (query); Archive and Admin drop them.
 */
export function navLinks(
  route: Route,
  board: string,
  query: string,
  tourId: string | null = null,
  multi = false,
  past = false,
): NavLink[] {
  const at = tabOf(route, past);
  const link = (tab: Tab, label: string, href: string, key?: string): NavLink => ({
    tab,
    label,
    href,
    ...(key ? { key } : {}),
    current: tab === at,
  });
  return [
    ...(multi ? [link('events', 'Events', homeHash(null) + query)] : []),
    link('board', 'Board', board),
    link('round', 'Round', roundHash(tourId) + query, 'o'),
    link('archive', 'Archive', ARCHIVE_HASH),
    link('admin', 'Admin', ADMIN_HASH),
  ];
}
