import type { Score } from './accuracy.js';
import type { DeadJob, Tier } from './queue.js';
export type { DeadJob, Score, Tier };

export type StreamStatus = 'connected' | 'reconnecting';
export type Result = '1-0' | '0-1' | '1/2-1/2' | '*';

export interface Player {
  name: string;
  title?: string;
  rating?: number;
}

/** The two copies of the Kibitzer's binary: main (MultiPV 1, its line is the best move for accuracy and marks) and
 *  multi (MultiPV N, more Lines for Viewers). */
export type EngineRole = 'main' | 'multi';

/** Kibitzer settings from the Admin page. options: shared by both copies, as sent in `setoption name X value V`, never
 *  Threads/Hash/MultiPV/SoftNodes (the Kibitzer sets those: see COPY_OPTIONS); buttons are not stored. multiPv: the
 *  multi copy's MultiPV (main's is 1). */
export interface EngineConfig {
  path: string;
  options: Record<string, string>;
  multiPv: number;
}

export interface Move {
  san: string;
  uci: string;
  clock: number | null; // ms left for the mover after this move, from [%clk]
}

/** complete: ran its full node budget (or ended early on a forced mate), or an interrupted deepening search that got deeper
 *  than the eval it replaced; provisional: the Job was interrupted. */
export type EvalKind = 'complete' | 'provisional';

/** One MultiPV line. White POV. `move` = UCI of san[0] (arrows: from = move.slice(0, 2), to = slice(2, 4)). */
export interface PvLine {
  score: Score;
  depth: number;
  move: string;
  san: string[];
}

/** The multi copy's Lines of a position: by multipv, best first; depth = lines[0].depth. nodes: how far it searched
 *  (the engine's count; absent in evals recorded before it was kept). */
export interface MultiLines {
  depth: number;
  lines: PvLine[];
  nodes?: number;
}

/** The main copy's search: score White POV (= lines[0].score); bestmove UCI; lines = its line (MultiPV 1), may be
 *  empty. multi: the multi copy's Lines of the same Job; null = it gave none (down, crashed). Absent in evals recorded
 *  before the second copy, whose `lines` held every MultiPV line: read the Lines with multiOf. nodes: how far it searched
 *  (a Complete search: its Pass's node budget; an interrupted deepening search: the nodes it searched). ms: the same in
 *  time, in evals recorded before node budgets (read both with nodesOf); neither in evals recorded before Passes. pass:
 *  the Pass of the Job that recorded it (0, 1; 2 = deep analysis); absent in evals recorded before it was kept. */
export interface Eval {
  score: Score;
  depth: number;
  kind: EvalKind;
  bestmove: string | null;
  lines: PvLine[];
  multi?: MultiLines | null;
  nodes?: number;
  ms?: number;
  pass?: number;
}

/** plies[0] = start position (move null, at null). at = arrival ms epoch; null = start or already played when first seen. */
export interface Ply {
  move: Move | null;
  at: number | null;
  eval: Eval | null;
}

export interface Board {
  id: string; // Lichess game id
  board: number; // 1-based, Lichess order (fetchRound boards[] index + 1)
  white: Player;
  black: Player;
  result: Result;
  tracked: boolean; // analysed automatically (topN, or the Admin's set); every Board is shown either way
  opening: string | null;
  clocks: { white: number | null; black: number | null }; // ms, from fetchRound at startRound
  plies: Ply[]; // recorded for every Board of the Round, tracked or not
}

/** startsAt ms epoch; boards in Lichess order. eventName copied in so a Round file alone re-shows the Round. */
export interface Round {
  tourId: string;
  roundId: string;
  name: string;
  eventName: string;
  startsAt: number | null;
  boards: Board[];
}

/** The registered Event. */
export interface RegisteredEvent {
  tourId: string;
  name: string;
  link: string;
}

export const DEFAULT_TOP_N = 8;

/** Which Passes are on: [0] right away (always), [1] in free time. Their node budgets are fixed: PASS_NODES. Deep
 *  analysis is no Pass: it runs on request, on its own engines (src/deep.ts). */
export type PassesOn = [true, boolean];
/** Passes of a fresh state file. */
export const DEFAULT_PASSES: PassesOn = [true, true];

/** Running Job's output so far: the main copy's (depth, nps, lines) and the multi copy's (null: not searching). Transient. */
export interface SearchInfo {
  boardId: string;
  ply: number;
  engine: string;
  depth: number;
  nps: number | null;
  lines: PvLine[];
  multi: (MultiLines & { nps: number | null }) | null;
  startedAt: number; // ms epoch
  tier: Tier; // of the running Job
  pass: number; // of the running Job
  nodes: number | null; // the main copy's nodes so far
  budget: number; // its node budget
  deep?: true; // a deep search (shared/deep.ts deepSearchAt), not the live Queue's Job
}

/** One deep lane's search so far (the main copy: MultiPV 1; the multi copy: the Lines). Transient. */
export interface DeepLane {
  ply: number;
  depth: number;
  nps: number | null;
  nodes: number | null;
  budget: number;
  startedAt: number; // ms epoch
  lines: PvLine[];
}

/** The deep searches of the Board under deep analysis: each lane walks its plies on its own, so they can be on
 *  different plies (null: that lane is not searching). Site-wide, transient. */
export interface DeepSearch {
  boardId: string;
  engine: string;
  main: DeepLane | null;
  multi: DeepLane | null;
}

/** Queue as Viewers need it: current-tier Jobs in run order (position = index + 1), backfill count, the latest
 *  plies waiting in backfill for a full search after an eviction, and the deep requests (site-wide, any Round), oldest
 *  first: left of total plies still to search. Transient. */
export interface QueueView {
  current: { boardId: string; ply: number }[];
  backfill: number;
  deferred: { boardId: string; ply: number }[];
  deep: { boardId: string; left: number; total: number }[];
}

/** One registered Event as the Viewers list it. */
export interface EventSummary {
  tourId: string;
  name: string;
  primary: boolean;
  round: { roundId: string; name: string; startsAt: number | null } | null; // Current Round
  live: boolean; // a Tracked Board of the Current Round is being played (boardState 'live'); false = upcoming, over, or no Round
  tracked: number; // Tracked boards of the Current Round
  boards: number; // every Board of the Current Round (0 with no Round)
  done: boolean; // every Board of the Current Round has a result (false with no Round or no Boards)
  top: TopBoard[]; // the first Tracked Boards of the Current Round (up to TOP_BOARDS), in board order
  // The Follower's last poll; both absent until its first one. next: the Round after the Current Round (with none:
  // the Round it waits for); finished: every Round of the Event is finished.
  next?: { name: string; startsAt: number | null } | null;
  finished?: boolean;
}

/** A Board as the Events page lists it: its latest ply and that ply's (or the last earlier) stored score. */
export interface TopBoard {
  board: number;
  white: string;
  black: string;
  result: Result;
  ply: number; // plies.length - 1
  score: Score | null;
}
export const TOP_BOARDS = 3;

/** Round in a Snapshot carries every Board, Tracked or not. */
export interface Snapshot {
  events: EventSummary[]; // every registered Event, in registration order
  event: RegisteredEvent | null;
  round: Round | null;
  search: SearchInfo | null;
  deepSearch: DeepSearch | null; // site-wide: the deep lanes' searches (any Round)
  queue: QueueView;
  stream: StreamStatus | null;
}

/** Per-board events carry boardId and are sent for every Board of the Current Round. */
export type SseEvent =
  | { type: 'snapshot'; snapshot: Snapshot; now?: number } // event change, startRound; now = server ms, first frame only
  | { type: 'board'; board: Board } // upsert one Board (tracked flag changed, retract, opening, added on Lichess)
  | { type: 'ply'; boardId: string; index: number; ply: Ply } // append (index = plies.length) or eval upsert
  | { type: 'result'; boardId: string; result: Result }
  | { type: 'search'; search: SearchInfo | null }
  | { type: 'deep-search'; deep: DeepSearch | null } // site-wide
  | { type: 'queue'; queue: QueueView }
  | { type: 'stream-status'; status: StreamStatus | null }
  | { type: 'events'; events: EventSummary[] }; // site-wide: a summary changed

/** Site-wide settings of the state file (not per Event). */
export interface SiteSettings {
  engine: EngineConfig | null; // null = Admin page defaults
  passes: PassesOn | null; // null = unset: Queue idles
}

/** One registered Event as persisted: its own topN, Current Round's file and Dead-letter queue. */
export interface PersistedEvent {
  event: RegisteredEvent;
  topN: number; // default Tracked boards for its next Round
  current: { tourId: string; roundId: string } | null; // Current Round's file
  dead: DeadJob[]; // Dead-letter queue (of the Current Round)
}

/** An Admin's deep analysis of one finished Board (of any Round: current, concluded or archived), on the deep pair
 *  (src/deep.ts): a 100M-node search of every ply in `left`, last ply first. left: plies not written yet (at the
 *  request: shared/deep.ts deepPlies; searched in descending order, whatever the order saved); total: how many it
 *  started with; at: when it was requested (ms epoch). Ends when left is empty. */
export interface DeepRequest {
  tourId: string;
  roundId: string;
  boardId: string;
  board: number;
  at: number;
  left: number[];
  total: number;
}

/** data/state.json. events in registration order; primary = the tourId of the Primary Event (null when none); deep =
 *  deep analysis requests, oldest first (they outlive their Event). */
export interface PersistedState {
  version: 7;
  settings: SiteSettings;
  primary: string | null;
  events: PersistedEvent[];
  deep: DeepRequest[];
}

/** data/rounds/<tourId>/<roundId>.json. The Archive = every such file except the Current Round's. */
export type PersistedRound = Round & { version: 2 };
