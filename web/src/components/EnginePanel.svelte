<script lang="ts">
  import { play, type PanelInfo } from '$shared/viewer';
  import { formatNodes } from '$shared/passes';
  import { formatLine, formatScore } from '$lib/format';
  import Board from './Board.svelte';

  // fen: the position at info.ply, which the lines are played from. Two sections, one per engine copy: the main
  // engine (MultiPV 1: the eval, accuracy and marks) and the Lines engine (MultiPV N, the same node budget).
  type Props = { info: PanelInfo | null; fen: string };
  const { info, fen }: Props = $props();

  let hovered = $state<number | 'main' | null>(null); // a Lines row, or the main line
  const pv = $derived(hovered === null ? undefined : (hovered === 'main' ? info?.main : info?.lines[hovered])?.san);
  const preview = $derived.by(() => {
    try {
      return pv && play(fen, pv);
    } catch {
      return undefined; // a line that doesn't fit the board (stale after a move upsert): no preview
    }
  });
  /** "d30 · 10M nodes · Pass 2" (deep analysis: "Deep"); a part not known is left out. */
  const stats = (depth: number, nodes: number | null, pass: number | null) =>
    [
      depth ? `d${depth}` : null,
      nodes === null ? null : `${formatNodes(nodes)} nodes`,
      pass === null ? null : pass >= 2 ? 'Deep' : `Pass ${pass + 1}`,
    ]
      .filter(Boolean)
      .join(' · ');
  const n = $derived(info?.lines.length ?? 0);
</script>

{#snippet moves(ply: number, san: string[])}
  {#each formatLine(ply, san).split(' ') as t, j (j)}<span class:num={/^\d+\.+$/.test(t)}>{t + ' '}</span>{/each}
{/snippet}

<div class="engines" aria-label="Engine lines">
  <section class="card" aria-labelledby="eng-main">
    <header>
      <span class="badge main">MAIN ENGINE</span>
      <h3 id="eng-main">Depth focus · 1 line</h3>
      {#if info}<span class="stats">{stats(info.depth, info.nodes, info.pass)}</span>{/if}
    </header>
    {#if info?.main}
      {@const main = info.main}
      <div
        class="mainLine"
        role="group"
        aria-label="Main line"
        onmouseenter={() => (hovered = 'main')}
        onmouseleave={() => (hovered = null)}
      >
        <span class="eval">{formatScore(main.score)}</span>
        <div class="best">
          <span class="bestMove">Best <b>{formatLine(info.ply, main.san.slice(0, 1))}</b></span>
          {#if main.san.length > 1}<span class="pv full">{@render moves(info.ply + 1, main.san.slice(1))}</span>{/if}
        </div>
      </div>
      <p class="foot">Sets the eval bar, graph, accuracy and move marks.</p>
    {:else}
      <p class="empty">{info ? 'Waiting for its line…' : 'No engine output'}</p>
    {/if}
  </section>

  {#if info?.lines.length}
    <section class="card" aria-labelledby="eng-lines">
      <header>
        <span class="badge">LINES ENGINE</span>
        <h3 id="eng-lines">Top {n} candidates · MultiPV {n}</h3>
        <span class="stats">{stats(info.linesDepth, info.linesNodes, info.pass)}</span>
      </header>
      <p class="note">
        A second engine splits the same node budget across {n} moves, so it searches shallower and its evals can differ from
        the main engine.
      </p>
      <ol aria-label="Lines">
        {#each info.lines as line, i (i)}
          {@const same = !!info.main && line.move === info.main.move}
          <li onmouseenter={() => (hovered = i)} onmouseleave={() => (hovered = null)}>
            <span class="score" class:same>{formatScore(line.score)}</span>
            <span class="pv">{@render moves(info.ply, line.san)}</span>
            {#if same}<span class="pill">same as main · shallower</span>{/if}
          </li>
        {/each}
      </ol>
    </section>
  {/if}
  {#if preview}<div class="preview"><Board position={preview} /></div>{/if}
</div>

<style>
  .engines {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card {
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--surface3);
    background: var(--surface2);
  }
  .badge {
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface3);
    color: var(--text2);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
  }
  .badge.main {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--onLight);
  }
  h3 {
    flex: 1 1 auto;
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .stats {
    color: var(--muted);
    font: 500 12px var(--fontMono);
    white-space: nowrap;
  }
  .mainLine {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 12px 14px 6px;
  }
  .mainLine:hover {
    background: var(--surface3);
  }
  .eval {
    flex: none;
    min-width: 84px;
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--evalW);
    color: var(--onLight);
    font: 600 24px var(--fontMono);
    text-align: center;
  }
  .best {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .bestMove {
    color: var(--muted);
    font-size: 13px;
  }
  .bestMove b {
    color: var(--text);
    font: 600 15px var(--fontMono);
  }
  /* The main line's PV wraps to three rows at most, so the Lines below keep their place. */
  .pv.full {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    color: var(--text2);
    white-space: normal;
    line-height: 1.55;
  }
  .foot,
  .note,
  .empty {
    margin: 0;
    color: var(--muted);
    font-size: 12px;
  }
  .foot {
    padding: 0 14px 12px;
  }
  .note {
    padding: 8px 14px 6px;
  }
  .empty {
    padding: 10px 14px 12px;
    font-size: 14px;
  }
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 34px;
    padding: 0 14px;
    border-top: 1px solid var(--surface3);
  }
  li:hover {
    background: var(--surface3);
  }
  .score {
    flex: none;
    width: 58px;
    padding: 1px 0;
    border-radius: 4px;
    background: var(--line);
    font: 600 13px var(--fontMono);
    text-align: center;
  }
  .score.same {
    color: var(--muted);
  }
  .pv {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    color: var(--text2);
    font: 400 13.5px var(--fontMono);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .num {
    color: var(--dim);
  }
  .pill {
    flex: none;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--accentBg);
    color: var(--accent);
    font-size: 11px;
    font-weight: 600;
  }
  /* End position of the hovered line, over the cards below. */
  .preview {
    position: absolute;
    top: 100%;
    right: 12px;
    z-index: 2;
    width: 320px;
    overflow: hidden;
    border: 4px solid var(--surface);
    border-radius: var(--radius);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  }
</style>
