<script lang="ts">
  import type { Mark, Score } from '$shared/accuracy';
  import { MARK_GLYPH } from '$shared/analysis';
  import { evalSeries, graphTicks, moveTicks, plyLabel } from '$shared/graph';
  import type { Ply } from '$shared/types';

  // The main engine's eval in pawns, White's view, on a ±scale that grows with the game. Plain SVG in a 1000 × 200 box
  // stretched to the plot (strokes keep their width); dots and the readout are HTML on top, placed in %.
  type Props = {
    plies: Ply[];
    marks: (Mark | null)[];
    live: Score | null;
    cursor: number | null;
    onJump: (ply: number) => void;
  };
  const { plies, marks, live, cursor, onJump }: Props = $props();

  const s = $derived(evalSeries(plies, live));
  const last = $derived(Math.max(1, plies.length - 1));
  const x = (i: number) => (i / last) * 1000;
  const y = (v: number) => 100 - (v / s.scale) * 100;
  const left = (i: number) => `${(i / last) * 100}%`;
  const top = (v: number) => `${y(v) / 2}%`;
  const ticks = $derived(graphTicks(s.scale));
  const xticks = $derived(moveTicks(plies.length - 1));

  // Runs of plies with an eval: one line and one fill each.
  const runs = $derived.by(() => {
    const out: number[][] = [];
    s.plot.forEach((v, i) => {
      if (v === null) return;
      if (i > 0 && s.plot[i - 1] !== null) out.at(-1)!.push(i);
      else out.push([i]);
    });
    return out;
  });
  const pts = (run: number[]) => run.map((i) => `${x(i)},${y(s.plot[i]!)}`).join(' ');
  const area = (run: number[]) => `${x(run[0])},100 ${pts(run)} ${x(run.at(-1)!)},100`;
  // A segment touching a Provisional eval is dashed and muted.
  const dashed = $derived(
    s.plot.flatMap((v, i) =>
      i > 0 && v !== null && s.plot[i - 1] !== null && (s.provisional[i] || s.provisional[i - 1]) ? [i] : [],
    ),
  );
  const dots = $derived(
    marks.flatMap((m, i) => (m && s.plot[i] !== null && s.plot[i] !== undefined ? [{ i, m, v: s.plot[i]! }] : [])),
  );

  let plot: HTMLDivElement;
  let hover = $state<number | null>(null);
  const plyAt = (e: MouseEvent) => {
    const r = plot.getBoundingClientRect();
    return Math.max(0, Math.min(plies.length - 1, Math.round(((e.clientX - r.left) / r.width) * last)));
  };
  const hoverV = $derived(hover === null ? null : s.plot[hover]);
</script>

<figure>
  <figcaption>
    <b>EVAL</b>
    <span class="caption">Main engine · White's view · scale ±{s.scale}</span>
    <span class="fill"></span>
    {#each ['inaccuracy', 'mistake', 'blunder'] as const as m (m)}
      <span class="key"><i class={m}></i>{MARK_GLYPH[m]}</span>
    {/each}
  </figcaption>
  <div class="body">
    <div class="ylabels" aria-hidden="true">
      {#each ticks as t (t.value)}<span class:zero={t.value === 0} style:top={top(t.value)}>{t.label}</span>{/each}
    </div>
    <!-- Pointer only, as before: the move list is the keyboard's way to a ply. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <div
      class="plot"
      role="img"
      aria-label="Eval graph, scale plus or minus {s.scale}"
      bind:this={plot}
      onpointermove={(e) => (hover = plyAt(e))}
      onpointerleave={() => (hover = null)}
      onclick={(e) => onJump(plyAt(e))}
    >
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        {#each ticks as t (t.value)}
          <line class="grid" class:zero={t.value === 0} x1="0" x2="1000" y1={y(t.value)} y2={y(t.value)} />
        {/each}
        {#each runs as run, k (k)}
          <polygon class="area" points={area(run)} />
          <polyline class="line" points={pts(run)} />
        {/each}
        {#each dashed as i (i)}
          <line class="provisional" x1={x(i - 1)} x2={x(i)} y1={y(s.plot[i - 1]!)} y2={y(s.plot[i]!)} />
        {/each}
        {#if cursor !== null}<line class="cursor" x1={x(cursor)} x2={x(cursor)} y1="0" y2="200" />{/if}
        {#if hover !== null}<line class="cross" x1={x(hover)} x2={x(hover)} y1="0" y2="200" />{/if}
      </svg>
      {#each dots as d (d.i)}<i class="dot {d.m}" style:left={left(d.i)} style:top={top(d.v)}></i>{/each}
      {#if hover !== null}
        {#if hoverV !== null && hoverV !== undefined}
          <i class="spot" style:left={left(hover)} style:top={top(hoverV)}></i>
        {/if}
        <div class="tip" style:left="calc({Math.min((hover / last) * 100, 70)}% + 10px)">
          {plyLabel(plies, marks, hover, s.scores[hover] ?? null)}
        </div>
      {/if}
    </div>
  </div>
  <div class="xlabels" aria-hidden="true">
    {#each xticks as t (t.ply)}<span style:left={left(t.ply)}>{t.label}</span>{/each}
  </div>
</figure>

<style>
  figure {
    margin: 0;
    color: var(--muted);
    font-size: 12px;
    line-height: 1.3;
  }
  figcaption {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 8px;
  }
  figcaption b {
    letter-spacing: 0.08em;
  }
  .fill {
    flex: 1;
  }
  .key {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .key i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .body {
    display: flex;
    gap: 6px;
  }
  .ylabels {
    position: relative;
    flex: none;
    width: 30px;
    height: 96px;
    color: var(--dim);
    font: 500 11px var(--fontMono);
    text-align: right;
  }
  .ylabels span {
    position: absolute;
    right: 0;
    transform: translateY(-50%);
  }
  .ylabels .zero {
    color: var(--text2);
  }
  .plot {
    position: relative;
    flex: 1;
    height: 96px;
    cursor: crosshair;
  }
  svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  svg line,
  svg polyline {
    vector-effect: non-scaling-stroke;
  }
  .grid {
    stroke: var(--surface3);
    stroke-width: 1;
  }
  .grid.zero {
    stroke: var(--dim);
  }
  .area {
    fill: var(--graphW);
  }
  .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
  }
  .provisional {
    stroke: var(--muted);
    stroke-dasharray: 4 4;
    stroke-width: 2;
  }
  .cursor {
    stroke: var(--text);
    stroke-width: 2;
  }
  .cross {
    stroke: var(--text2);
    stroke-width: 1;
  }
  .dot,
  .spot {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
  }
  .dot {
    width: 9px;
    height: 9px;
    margin: -5px 0 0 -5px;
    border: 1.5px solid var(--surface);
  }
  .spot {
    width: 11px;
    height: 11px;
    margin: -6px 0 0 -6px;
    border: 2px solid var(--accent);
    background: var(--text);
  }
  .inaccuracy {
    background: var(--inaccuracy);
  }
  .mistake {
    background: var(--mistake);
  }
  .blunder {
    background: var(--blunder);
  }
  .tip {
    position: absolute;
    top: 4px;
    padding: 5px 9px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: 600 12px var(--fontMono);
    white-space: nowrap;
    pointer-events: none;
  }
  .xlabels {
    position: relative;
    height: 16px;
    margin: 4px 0 0 36px;
    color: var(--dim);
    font: 500 11px var(--fontMono);
  }
  .xlabels span {
    position: absolute;
    transform: translateX(-50%);
  }
</style>
