import type { Score } from './accuracy.js';
import type { Board } from './types.js';
import { boardState, formatResult, formatScore, shortName } from './viewer.js';

/** Browser tab titles: the page's parts, then the site's name. */
const SITE = 'Kibitzer';
const title = (...parts: (string | null | undefined)[]): string => [...parts.filter(Boolean), SITE].join(' · ');

export const siteTitle = (): string => SITE;
export const eventsTitle = (): string => title('Events');
export const adminTitle = (): string => title('Admin');
export const archiveTitle = (): string => title('Archive');

/** A Round's overview: 'Game 10 · FIDE WCC 2026 · Kibitzer'. */
export const overviewTitle = (round: string | null, event: string | null): string => title(round, event);

/**
 * A game: 'Gukesh–Sindarov ½-½ · Game 9 · Kibitzer' once it has a result; while it is being played (and not in a past
 * Round) '● Gukesh–Sindarov +0.23 · Game 10 · Kibitzer' with the latest eval (none yet: no eval); else the pairing.
 */
export function gameTitle(b: Board, round: string | null, score: Score | null, past = false): string {
  const pairing = `${shortName(b.white.name)}–${shortName(b.black.name)}`;
  if (b.result !== '*') return title(`${pairing} ${formatResult(b.result)}`, round);
  if (!past && boardState(b) === 'live') return title(`● ${pairing}${score ? ` ${formatScore(score)}` : ''}`, round);
  return title(pairing, round);
}
