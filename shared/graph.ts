import type { Mark, Score } from './accuracy.js';
import { MARK_GLYPH } from './analysis.js';
import { moveNumber } from './cursor.js';
import type { Ply } from './types.js';
import { formatScore } from './viewer.js';

/** The graph's largest scale, in pawns. */
export const MAX_SCALE = 10;

/** A score in pawns, White's view; null for a mate (it has no size in pawns). */
export const pawnsOf = (s: Score): number | null => ('mate' in s ? null : s.cp / 100);

/** The y scale (±scale pawns): min(10, max(1, ceil(max |eval|))) over the scores given. Mates are left out, so one mate
 *  does not pin the scale at ±10; they plot at ±scale. */
export function graphScale(scores: readonly (Score | null)[]): number {
  const max = Math.max(0, ...scores.map((s) => Math.abs((s && pawnsOf(s)) ?? 0)));
  return Math.min(MAX_SCALE, Math.max(1, Math.ceil(max)));
}

/** Where a score plots, in pawns, within ±scale: a mate (and any value beyond the scale) at the edge on its side. */
export function plotValue(s: Score, scale: number): number {
  const p = pawnsOf(s);
  if (p === null) return 'mate' in s && s.mate < 0 ? -scale : scale;
  return Math.max(-scale, Math.min(scale, p));
}

/** The eval graph of a game: the main engine's score per ply (null = no eval), the Live search's score standing in
 *  for the current position; where each plots; the scale; which plies hold a Provisional eval (drawn differently). */
export interface EvalSeries {
  scores: (Score | null)[];
  plot: (number | null)[];
  scale: number;
  provisional: boolean[];
}

export function evalSeries(plies: readonly Ply[], live: Score | null): EvalSeries {
  const scores = plies.map((p) => p.eval?.score ?? null);
  if (live && scores.length) scores[scores.length - 1] = live;
  const scale = graphScale(scores);
  return {
    scores,
    plot: scores.map((s) => (s ? plotValue(s, scale) : null)),
    scale,
    provisional: plies.map((p) => p.eval?.kind === 'provisional'),
  };
}

/** A y tick label: '+4', '+2', '0', '−2', '−4'; halves of an odd scale with one decimal ('+1.5'). */
const tickLabel = (v: number): string => {
  const n = Math.abs(v);
  const text = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return v > 0 ? `+${text}` : v < 0 ? `−${text}` : '0';
};

/** Y ticks, top to bottom: ±scale, ±scale/2 and 0. */
export const graphTicks = (scale: number): { value: number; label: string }[] =>
  [scale, scale / 2, 0, -scale / 2, -scale].map((value) => ({ value, label: tickLabel(value) }));

/** X ticks every 10 moves: at White's move m (ply 2m - 1) up to the latest ply, labelled with m. */
export function moveTicks(latest: number): { ply: number; label: string }[] {
  const out: { ply: number; label: string }[] = [];
  for (let m = 10; 2 * m - 1 <= latest; m += 10) out.push({ ply: 2 * m - 1, label: String(m) });
  return out;
}

/** The hover readout of ply i: '21… fxg6?? +3.04', '12. Nf3 0.00', 'Start +0.20'; no eval → the move alone. */
export function plyLabel(
  plies: readonly Ply[],
  marks: readonly (Mark | null)[],
  i: number,
  score: Score | null,
): string {
  const san = plies[i]?.move?.san;
  const mark = marks[i];
  const move = san ? `${moveNumber(i)} ${san}${mark ? MARK_GLYPH[mark] : ''}` : moveNumber(i);
  return score ? `${move} ${formatScore(score)}` : move;
}
