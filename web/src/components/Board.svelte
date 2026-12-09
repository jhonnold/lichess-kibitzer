<script lang="ts">
  import { Chessground } from 'chessground';
  import type { Api } from 'chessground/api';
  import type { DrawBrush, DrawShape } from 'chessground/draw';
  import type { Dests, Key } from 'chessground/types';
  import 'chessground/assets/chessground.base.css';
  import 'chessground/assets/chessground.brown.css';
  import 'chessground/assets/chessground.cburnett.css';
  import { evalTags, type ArrowSpec, type ArrowStrength, type EvalTag } from '$shared/arrows';
  import { legalDests } from '$shared/viewer';
  import type { Position } from '$lib/position';

  // Engine-line arrows, no labels: the main engine's move dark and opaque, alternatives pale, an inaccuracy-level one
  // faintest. Chessground rounds brush opacity to tenths. With evals on, each arrow's chip has its own fill.
  const BRUSHES: Record<string, DrawBrush> = {
    kibBest: { key: 'kb', color: '#0b5c12', opacity: 1, lineWidth: 15 },
    kibGood: { key: 'kg', color: '#15781B', opacity: 0.5, lineWidth: 10 },
    kibInacc: { key: 'ki', color: '#15781B', opacity: 0.3, lineWidth: 8 },
  };
  const STYLE: Record<ArrowStrength, { brush: string; fill: string }> = {
    best: { brush: 'kibBest', fill: '#0b5c12' },
    good: { brush: 'kibGood', fill: '#3d7a42' },
    inaccuracy: { brush: 'kibInacc', fill: '#5f7d62' },
  };

  // With onMove: legal moves for either side (the Viewer's own exploration). Without: view only. evals: an eval tag
  // on each arrow's destination square.
  type Props = {
    position: Position;
    onMove?: (from: string, to: string) => void;
    arrows?: ArrowSpec[];
    evals?: boolean;
    coordinates?: boolean;
    orientation?: 'white' | 'black';
  };
  const { position, onMove, arrows = [], evals = false, coordinates = true, orientation = 'white' }: Props = $props();

  /**
   * One eval tag as chessground custom SVG (`center: 'dest'`: a 100-unit box over the square, origin its top-left
   * corner, as chessground's custom-SVG layer is offset half a square). In the square's top-right corner, 3 px in;
   * text 17% of a square (at least 10 px), mono 700, on a 72% dark plate; chips left to right in the tag's order,
   * darkest first.
   */
  function tagSvg(tag: EvalTag, squarePx: number): string {
    const u = 100 / squarePx; // units per px
    const fs = Math.max(10, squarePx * 0.17) * u;
    const [pad, gap, padX, h] = [2 * u, 2 * u, 4 * u, fs * 1.5];
    const widths = tag.chips.map((c) => c.label.length * fs * 0.6 + 2 * padX); // mono: 0.6 em a character
    const w = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1) + 2 * pad;
    const [right, top] = [100 - 3 * u, 3 * u];
    let x = right - w + pad;
    const chips = tag.chips.map((c, i) => {
      const cw = widths[i];
      const el =
        `<rect x="${x}" y="${top + pad}" width="${cw}" height="${h}" rx="${3 * u}" fill="${STYLE[c.strength].fill}"/>` +
        `<text x="${x + cw / 2}" y="${top + pad + h / 2}" text-anchor="middle" dominant-baseline="central">${c.label}</text>`;
      x += cw + gap;
      return el;
    });
    return (
      `<g style="font: 700 ${fs}px var(--fontMono); fill: #fff">` +
      `<rect x="${right - w}" y="${top}" width="${w}" height="${h + 2 * pad}" rx="${5 * u}" fill="rgba(22,21,18,0.72)"/>` +
      `${chips.join('')}</g>`
    );
  }
  let squarePx = $state(0);

  let host: HTMLDivElement;
  let cg: Api | undefined;

  // Created once; chessground's own ResizeObserver follows the host's size.
  $effect(() => {
    cg = Chessground(host, {
      viewOnly: !onMove,
      coordinates,
      animation: { enabled: !!onMove, duration: 150 }, // view-only (preview) boards snap
      movable: { free: false, color: 'both', events: { after: (from, to) => onMove?.(from, to) } },
    });
    Object.assign(cg.state.drawable.brushes, BRUSHES);
    return () => cg?.destroy();
  });
  $effect(() => {
    const { fen, turn, check, lastMove } = position;
    const dests = (onMove ? legalDests(fen) : new Map()) as Dests;
    cg?.set({ fen, turnColor: turn, check, lastMove: lastMove as Key[] | undefined, orientation, movable: { dests } });
  });
  // The square size in px, for the eval tags' fixed px sizes.
  $effect(() => {
    const ro = new ResizeObserver(() => (squarePx = host.clientWidth / 8));
    ro.observe(host);
    return () => ro.disconnect();
  });
  $effect(() => {
    const shapes = arrows.map((a): DrawShape => ({
      orig: a.from as Key,
      dest: a.to as Key,
      brush: STYLE[a.strength].brush,
      modifiers: { lineWidth: a.rank ? Math.max(6, 11 - a.rank) : 15 },
    }));
    const tags =
      evals && squarePx > 0
        ? evalTags(arrows).map((t): DrawShape => ({
            orig: t.square as Key,
            customSvg: { html: tagSvg(t, squarePx), center: 'dest' },
          }))
        : [];
    cg?.setAutoShapes([...shapes, ...tags]);
  });
</script>

<div class="board" bind:this={host}></div>

<style>
  .board {
    width: 100%;
    aspect-ratio: 1;
  }
</style>
