import type { ArchiveEvent, ArchiveRound } from './archive.js';
import { moveNumber } from './cursor.js';
import { boardHash, eventRoundHash, homeHash, roundHash } from './route.js';
import { DEFAULT_TOP_N, type Board, type EventSummary, type Snapshot } from './types.js';
import { formatResult, formatScore, pairingOf, shortName } from './viewer.js';

/** Default Tracked boards of a newly added Event: DEFAULT_TOP_N shared by the registered Events, the new one counted. */
export const defaultTopN = (events: number): number => Math.max(1, Math.floor(DEFAULT_TOP_N / Math.max(1, events)));

/** A route's tourId the server does not follow (deep link to an unknown or removed Event). False until a snapshot. */
export const unknownTour = (snap: Snapshot | null, tourId: string | null): boolean =>
  tourId !== null && !!snap && !snap.events.some((e) => e.tourId === tourId);

export const gamesText = (n: number): string => `${n} ${n === 1 ? 'game' : 'games'}`;

const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
/** '4 Dec' (local time). */
export const shortDate = (at: number): string => new Date(at).toLocaleDateString('en-GB', DAY);
/** '25 May – 5 Jun 2026', '28 Dec 2025 – 5 Jan 2026', '5 Jun 2026' (one day); '' with no date. */
export function dateSpan(from: number | null, to: number | null): string {
  const [a, b] = [from ?? to, to ?? from];
  if (a === null || b === null) return '';
  const [da, db] = [new Date(a), new Date(b)];
  const full = (d: Date) => d.toLocaleDateString('en-GB', { ...DAY, year: 'numeric' });
  if (da.toDateString() === db.toDateString()) return full(db);
  return `${da.getFullYear() === db.getFullYear() ? shortDate(a) : full(da)} – ${full(db)}`;
}

/** The span of the dated Rounds (rounds in startsAt order, undated ones last). */
const datesOf = (rounds: readonly ArchiveRound[]): string => {
  const dated = rounds.filter((r) => r.startsAt !== null);
  return dateSpan(dated[0]?.startsAt ?? null, dated.at(-1)?.startsAt ?? null);
};

/** One live Event in the top bar's "Live now" menu. detail: 'Game 10 · 1 game · Gukesh–Sindarov' (the pairing only for
 *  a 1-game Round whose game is Tracked). */
export interface LiveItem {
  tourId: string;
  name: string;
  detail: string;
  current: boolean;
}
export const liveMenu = (events: readonly EventSummary[], current: string | null): LiveItem[] =>
  events
    .filter((e) => e.live)
    .map((e) => {
      const one = e.boards === 1 && e.top[0];
      return {
        tourId: e.tourId,
        name: e.name,
        detail: [e.round?.name, gamesText(e.boards), one && pairingOf(one.white, one.black)]
          .filter(Boolean)
          .join(' · '),
        current: e.tourId === current,
      };
    });

/** One followed Event on the Events page. */
export interface EventCard {
  tourId: string;
  name: string;
  // live: a Tracked Board has a move; over: every game of the Current Round has a result; upcoming: a Round, neither.
  // No Current Round: next: waiting for the next Round;
  // finished: every Round finished; idle: no Rounds yet, or not polled yet (`polled` false)
  state: 'live' | 'over' | 'upcoming' | 'next' | 'finished' | 'idle';
  round: string | null; // Current Round name
  games: number; // Boards of the Current Round
  startsAt: number | null; // upcoming only (for the countdown)
  next: { name: string; startsAt: number | null } | null; // state next only
  polled: boolean;
  tracked: number;
  primary: boolean; // the Event the old `#/board/n` URLs follow
  top: { board: number; players: string; eval: string; move: string; href: string }[];
  // The Current Round's overview, else the newest past Round's; null with neither. The caller appends the query.
  overview: string | null;
  past: number; // archived Rounds of the Event
  pastHref: string | null; // the newest past Round's overview
}
/** A past Event: archived, no longer followed. */
export interface PastEvent {
  tourId: string;
  name: string;
  rounds: string; // '10 rounds'
  dates: string;
  href: string; // its newest Round's overview
}

const stateOf = (e: EventSummary): EventCard['state'] =>
  e.live ? 'live' : e.round ? (e.done ? 'over' : 'upcoming') : e.next ? 'next' : e.finished ? 'finished' : 'idle';
/** The archived Rounds are in startsAt order: the newest is the last. */
const newest = (a: ArchiveEvent | undefined): ArchiveRound | undefined => a?.rounds.at(-1);

/**
 * The Events page: `following` (every followed Event, in registration order) and `past` (archived Events no longer
 * followed, newest first as the index lists them). index null: not loaded yet (no past Rounds counted).
 */
export function homeGroups(
  events: readonly EventSummary[],
  index: readonly ArchiveEvent[] | null,
): { following: EventCard[]; past: PastEvent[] } {
  const archived = new Map((index ?? []).map((a) => [a.tourId, a]));
  const following = events.map((e): EventCard => {
    const state = stateOf(e);
    const last = newest(archived.get(e.tourId));
    const pastHref = last ? eventRoundHash(e.tourId, last.roundId) : null;
    return {
      tourId: e.tourId,
      name: e.name,
      state,
      round: e.round?.name ?? null,
      games: e.boards,
      startsAt: state === 'upcoming' ? e.round!.startsAt : null,
      next: state === 'next' ? e.next! : null,
      polled: e.finished !== undefined,
      tracked: e.tracked,
      primary: e.primary,
      top: e.top.map((b) => ({
        board: b.board,
        players: `${shortName(b.white)} – ${shortName(b.black)}`,
        eval: b.result !== '*' ? formatResult(b.result) : b.score ? formatScore(b.score) : '',
        move: b.ply > 0 ? moveNumber(b.ply) : '',
        href: boardHash(b.board, undefined, e.tourId),
      })),
      overview: e.round ? roundHash(e.tourId) : pastHref,
      past: archived.get(e.tourId)?.rounds.length ?? 0,
      pastHref,
    };
  });
  const followed = new Set(events.map((e) => e.tourId));
  const past = (index ?? [])
    .filter((a) => !followed.has(a.tourId) && a.rounds.length)
    .map((a) => ({
      tourId: a.tourId,
      name: a.name,
      rounds: `${a.rounds.length} ${a.rounds.length === 1 ? 'round' : 'rounds'}`,
      dates: datesOf(a.rounds),
      href: eventRoundHash(a.tourId, newest(a)!.roundId),
    }));
  return { following, past };
}

/** One Round in the Event header's Round picker. chip: LIVE, or a 1-game Round's result. */
export interface RoundOption {
  roundId: string;
  name: string;
  meta: string; // '4 Dec · Gukesh ½-½ Sindarov', '4 Dec · 10 games', '6 Dec · in progress'
  chip: { text: string; live: boolean } | null;
  href: string; // the caller appends the query
  selected: boolean;
}

/**
 * The Round picker of Event `tourId`: its Current Round first (`event`: its summary, null when not followed), then its
 * archived Rounds newest first. roundId: the Round on screen (null = the Current Round). In Game view a Round links to
 * its game when it has one Board, else (and in Overview) to its overview; the Current Round keeps the live forms.
 */
export function roundOptions(
  tourId: string,
  event: EventSummary | null,
  archived: ArchiveEvent | null,
  roundId: string | null,
  game: boolean,
): RoundOption[] {
  const when = (at: number | null) => (at === null ? [] : [shortDate(at)]);
  const cur = event?.round ?? null;
  const current: RoundOption[] = cur
    ? [
        {
          roundId: cur.roundId,
          name: cur.name,
          meta: [...when(cur.startsAt), event!.live ? 'in progress' : gamesText(event!.boards)].join(' · '),
          chip: event!.live ? { text: 'LIVE', live: true } : null,
          href: game ? homeHash(tourId) : roundHash(tourId),
          selected: roundId === null || roundId === cur.roundId,
        },
      ]
    : [];
  const past = [...(archived?.rounds ?? [])]
    .reverse()
    .filter((r) => r.roundId !== cur?.roundId)
    .map((r): RoundOption => ({
      roundId: r.roundId,
      name: r.name,
      meta: [
        ...when(r.startsAt),
        r.game
          ? `${shortName(r.game.white)} ${formatResult(r.game.result)} ${shortName(r.game.black)}`
          : gamesText(r.boards),
      ].join(' · '),
      chip: r.game && r.game.result !== '*' ? { text: formatResult(r.game.result), live: false } : null,
      href: eventRoundHash(tourId, r.roundId, game && r.boards === 1 ? 1 : undefined),
      selected: roundId === r.roundId,
    }));
  return [...current, ...past];
}

/** The Board order of the game chips: the Tracked ones first, then the others, each part in board order. */
export const gameOrder = (boards: readonly Board[]): Board[] => [
  ...boards.filter((b) => b.tracked),
  ...boards.filter((b) => !b.tracked),
];

/** The games before and after Board n in gameOrder (`[` `]`); null at either end. */
export function prevNextGame(boards: readonly Board[], n: number): { prev: number | null; next: number | null } {
  const order = gameOrder(boards);
  const i = order.findIndex((b) => b.board === n);
  if (i < 0) return { prev: null, next: null };
  return { prev: order[i - 1]?.board ?? null, next: order[i + 1]?.board ?? null };
}
