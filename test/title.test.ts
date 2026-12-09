import { describe, expect, it } from 'vitest';
import { adminTitle, eventsTitle, gameTitle, overviewTitle, siteTitle } from '../shared/title.js';
import type { Board, Result } from '../shared/types.js';

const board = (result: Result, moves: number): Board =>
  ({
    white: { name: 'Gukesh D' },
    black: { name: 'Sindarov, Javokhir' },
    result,
    plies: Array.from({ length: moves + 1 }, () => ({ move: null, at: null, eval: null })),
  }) as unknown as Board;

describe('titles', () => {
  it('pages', () => {
    expect(eventsTitle()).toBe('Events · Kibitzer');
    expect(adminTitle()).toBe('Admin · Kibitzer');
    expect(siteTitle()).toBe('Kibitzer');
    expect(overviewTitle('Game 10', 'FIDE WCC 2026')).toBe('Game 10 · FIDE WCC 2026 · Kibitzer');
    expect(overviewTitle(null, null)).toBe('Kibitzer');
  });

  it('a live game: ● pairing and the latest eval', () => {
    expect(gameTitle(board('*', 12), 'Game 10', { cp: 23 })).toBe('● Gukesh–Sindarov +0.23 · Game 10 · Kibitzer');
    expect(gameTitle(board('*', 12), 'Game 10', { cp: 0 })).toBe('● Gukesh–Sindarov 0.00 · Game 10 · Kibitzer');
    expect(gameTitle(board('*', 12), 'Game 10', null)).toBe('● Gukesh–Sindarov · Game 10 · Kibitzer');
  });

  it('a finished game: its result; upcoming, or unfinished in a past Round: the pairing', () => {
    expect(gameTitle(board('1/2-1/2', 80), 'Game 9', { cp: 0 }, true)).toBe('Gukesh–Sindarov ½-½ · Game 9 · Kibitzer');
    expect(gameTitle(board('1-0', 40), 'Game 10', { cp: 500 })).toBe('Gukesh–Sindarov 1-0 · Game 10 · Kibitzer');
    expect(gameTitle(board('*', 0), 'Game 11', null)).toBe('Gukesh–Sindarov · Game 11 · Kibitzer');
    expect(gameTitle(board('*', 30), 'Game 8', { cp: 40 }, true)).toBe('Gukesh–Sindarov · Game 8 · Kibitzer');
  });
});
