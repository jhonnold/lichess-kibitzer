import { describe, expect, it } from 'vitest';
import { copyOptions, engineConfig, migrateEngine } from '../shared/engine-config.js';

describe('migrateEngine', () => {
  it('drops Threads/Hash of a pre-copies config and moves its MultiPV to the multi copy', () => {
    const old = { path: '/e', options: { Threads: '4', Hash: '512', MultiPV: '3', Style: 'Risky' } };
    expect(migrateEngine(old)).toEqual({ path: '/e', options: { Style: 'Risky' }, multiPv: 3 });
  });

  it('drops the per-copy Threads/Hash of a version 5 config', () => {
    const v5 = {
      path: '/e',
      options: { Style: 'Risky' },
      main: { threads: 2, hash: 64 },
      multi: { threads: 2, hash: 64, multiPv: 4 },
    };
    expect(migrateEngine(v5)).toEqual({ path: '/e', options: { Style: 'Risky' }, multiPv: 4 });
  });

  it('falls back to the default for a missing or unusable MultiPV (1 is not a multi copy)', () => {
    expect(migrateEngine({ path: '/e', options: { MultiPV: '1', Hash: 'x' } })).toEqual(engineConfig('/e'));
  });

  it('keeps a current config as is', () => {
    const cfg = engineConfig('/e', { Style: 'Solid' }, 7);
    expect(migrateEngine(cfg)).toBe(cfg);
  });
});

describe('copyOptions', () => {
  const cfg = engineConfig('/e', { Style: 'Solid', MultiPV: '9', Hash: '2048', SoftNodes: 'false' }, 4);

  it('main: shared options, then Threads 1 and SoftNodes on, then MultiPV 1 last; no Hash', () => {
    expect(copyOptions(cfg, 'main')).toEqual([
      ['Style', 'Solid'],
      ['Threads', '1'],
      ['SoftNodes', 'true'],
      ['MultiPV', '1'],
    ]);
  });

  it('multi: MultiPV N; stray shared MultiPV/Hash/SoftNodes are never sent', () => {
    expect(copyOptions(cfg, 'multi')).toEqual([
      ['Style', 'Solid'],
      ['Threads', '1'],
      ['SoftNodes', 'true'],
      ['MultiPV', '4'],
    ]);
  });
});
