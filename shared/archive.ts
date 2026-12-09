import type { Board, QueueView, Result, Round, Snapshot } from './types.js';

/** Lichess game, round and tournament ids. Checked before an id from a URL reaches a file path. */
export const LICHESS_ID = /^[A-Za-z0-9]{8}$/;
export const isLichessId = (s: string): boolean => LICHESS_ID.test(s);

/** How a Board ended up in the Archive: a result, moves but no result, or no moves. */
export interface Outcomes {
  finished: number;
  unfinished: number;
  notPlayed: number;
}
export const outcomeOf = (b: Pick<Board, 'result' | 'plies'>): keyof Outcomes =>
  b.result !== '*' ? 'finished' : b.plies.length > 1 ? 'unfinished' : 'notPlayed';

/** One archived Round, without its Boards. boards = Board count; outcomes split them. */
export interface ArchiveRound {
  tourId: string;
  roundId: string;
  name: string;
  startsAt: number | null;
  boards: number;
  outcomes: Outcomes;
  game?: { white: string; black: string; result: Result }; // a 1-Board Round: its game
}
export interface ArchiveEvent {
  tourId: string;
  name: string;
  rounds: ArchiveRound[];
}
export type RoundMeta = ArchiveRound & { eventName: string };

export function roundMeta(r: Round): RoundMeta {
  const outcomes: Outcomes = { finished: 0, unfinished: 0, notPlayed: 0 };
  for (const b of r.boards) outcomes[outcomeOf(b)]++;
  return {
    tourId: r.tourId,
    roundId: r.roundId,
    name: r.name,
    eventName: r.eventName,
    startsAt: r.startsAt,
    boards: r.boards.length,
    outcomes,
    ...(r.boards.length === 1
      ? { game: { white: r.boards[0].white.name, black: r.boards[0].black.name, result: r.boards[0].result } }
      : {}),
  };
}

const byStart = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);
const collate = new Intl.Collator('en', { numeric: true });

/**
 * Group by tourId, dropping every Event's Current Round in `currents`. Rounds: startsAt ascending (null last), then name (numeric collation).
 * Events: by their latest Round's startsAt, newest first (null last). Event name = the last Round's non-empty
 * eventName, else tourId. An Event left with no Rounds is omitted.
 */
export function archiveIndex(
  metas: readonly RoundMeta[],
  currents: readonly { tourId: string; roundId: string }[],
): ArchiveEvent[] {
  const tours = new Map<string, RoundMeta[]>();
  for (const m of metas) {
    if (currents.some((c) => c.tourId === m.tourId && c.roundId === m.roundId)) continue;
    tours.set(m.tourId, [...(tours.get(m.tourId) ?? []), m]);
  }
  const events = [...tours].map(([tourId, ms]) => {
    ms.sort((a, b) => byStart(a.startsAt, b.startsAt) || collate.compare(a.name, b.name));
    const name = ms.findLast((m) => m.eventName)?.eventName ?? tourId;
    const rounds = ms.map(({ eventName: _, ...r }) => r);
    return { tourId, name, rounds, latest: ms.at(-1)!.startsAt };
  });
  events.sort((a, b) =>
    a.latest === b.latest ? 0 : a.latest === null ? 1 : b.latest === null ? -1 : b.latest - a.latest,
  );
  return events.map(({ latest: _, ...e }) => e);
}

/** Which archived Round the Viewer and overview are showing; their live-only UI is off when set. */
export interface ArchiveCtx {
  tourId: string;
  roundId: string;
}

/** A Snapshot for the Viewer/overview from an archived Round (every Board, as the API serves it). */
export function archiveSnapshot(r: Round): Snapshot {
  return {
    events: [],
    event: { tourId: r.tourId, name: r.eventName || r.tourId, link: '' },
    round: r,
    search: null,
    deepSearch: null,
    queue: { current: [], backfill: 0, deferred: [], deep: [] },
    stream: null,
  };
}

/** Some deep request is for a Board of the Round: the archived Round on screen is being written, so it is fetched
 *  again (Board ids are globally unique). */
export function deepInRound(deep: QueueView['deep'] | undefined, round: Round | null | undefined): boolean {
  return !!round && !!deep?.length && round.boards.some((b) => deep.some((d) => d.boardId === b.id));
}

/** An archived Round's Snapshot with what the live stream (`live`) says of its deep analysis: the deep requests of its
 *  Boards, and the deep search while it is on one of them. The same object when there is neither. */
export function withDeep(snap: Snapshot, live: Snapshot | null): Snapshot {
  const ids = new Set(snap.round?.boards.map((b) => b.id));
  const deep = live?.queue.deep.filter((d) => ids.has(d.boardId)) ?? [];
  const s = live?.deepSearch ?? null;
  const deepSearch = s && ids.has(s.boardId) ? s : null;
  if (!deep.length && !deepSearch && !snap.queue.deep.length && !snap.deepSearch) return snap;
  return { ...snap, deepSearch, queue: { ...snap.queue, deep } };
}
