<script lang="ts">
  import { MARK_GLYPH } from '$shared/analysis';
  import type { Mark } from '$shared/accuracy';
  import type { Ply } from '$shared/types';

  type Props = { plies: Ply[]; marks: (Mark | null)[]; cursor: number; follow: boolean; onJump: (ply: number) => void };
  const { plies, marks, cursor, follow, onJump }: Props = $props();

  // A scoresheet: one row per move pair (number · White · Black); rows fill a column top to bottom, then the next column
  // starts to the right. rows[n] = [index of White's move, index of Black's move] for full move n + 1.
  const rows = $derived(
    Array.from({ length: Math.ceil((plies.length - 1) / 2) }, (_, n) =>
      [2 * n + 1, 2 * n + 2].filter((i) => i < plies.length),
    ),
  );

  const ROW_PX = 28;
  let wrap: HTMLDivElement;
  let sheet: HTMLDivElement;
  // Rows per column: whole rows that fit the card's height, 3 to 10.
  let perColumn = $state(10);
  $effect(() => {
    const ro = new ResizeObserver(() => {
      perColumn = Math.min(10, Math.max(3, Math.floor((wrap.clientHeight - 10) / ROW_PX)));
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  });
  let scrolled = $state(false); // more to the left: the fade shows
  $effect(() => {
    void plies.length;
    void cursor;
    void perColumn;
    if (follow)
      sheet.scrollLeft = sheet.scrollWidth; // follow the latest move
    else if (cursor === 0) sheet.scrollLeft = 0;
    else keepInView(sheet.querySelector<HTMLElement>('.cur')?.closest('li'));
  });
  /** Scroll the sheet sideways only (scrollIntoView would also scroll the panel) so the whole row is in view. */
  function keepInView(li: HTMLElement | null | undefined) {
    if (!li) return;
    const [s, r] = [sheet.getBoundingClientRect(), li.getBoundingClientRect()];
    if (r.left < s.left) sheet.scrollLeft += r.left - s.left - 14;
    else if (r.right > s.right) sheet.scrollLeft += r.right - s.right + 14;
  }
</script>

<div class="wrap" bind:this={wrap}>
  <div class="sheet" bind:this={sheet} onscroll={() => (scrolled = sheet.scrollLeft > 0)}>
    <ol style:--rows={perColumn}>
      {#each rows as row, n (n)}
        <li>
          <span class="num">{n + 1}</span>
          {#each row as i (i)}
            {@const mark = marks[i]}
            <button type="button" class="move" class:cur={i === cursor} onclick={() => onJump(i)}>
              {plies[i].move!.san}{#if mark}<span class={mark}>{MARK_GLYPH[mark]}</span>{/if}
            </button>
          {/each}
        </li>
      {/each}
    </ol>
  </div>
  {#if scrolled}<div class="fade" aria-hidden="true"></div>{/if}
</div>

<style>
  .wrap {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
  }
  .sheet {
    height: 100%;
    padding: 0 14px 10px;
    overflow-x: auto;
    overflow-y: hidden;
  }
  ol {
    display: grid;
    grid-auto-columns: 232px;
    grid-auto-flow: column;
    grid-template-rows: repeat(var(--rows), 28px);
    column-gap: 24px;
    width: max-content;
    margin: 0;
    padding: 0;
    list-style: none;
    font: 400 14px var(--fontMono);
  }
  li {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr) minmax(0, 1fr);
    align-items: center;
    gap: 4px;
    border-bottom: 1px solid var(--surface3);
  }
  .num {
    padding-right: 6px;
    color: var(--muted);
    font-size: 12px;
    text-align: right;
  }
  .move {
    justify-self: start;
    padding: 1px 6px;
    border: 0;
    border-radius: 4px;
    font: inherit;
    color: inherit;
    text-align: left;
    white-space: nowrap;
    background: none;
    cursor: pointer;
  }
  .move:hover {
    background: var(--surface3);
  }
  .cur,
  .cur:hover {
    background: var(--accentPill);
    color: var(--text);
    font-weight: 600;
  }
  .inaccuracy,
  .mistake,
  .blunder {
    font-weight: 700;
  }
  .inaccuracy {
    color: var(--inaccuracy);
  }
  .mistake {
    color: var(--mistake);
  }
  .blunder {
    color: var(--blunder);
  }
  .fade {
    position: absolute;
    top: 0;
    bottom: 10px;
    left: 0;
    width: 28px;
    background: linear-gradient(90deg, var(--surface), transparent);
    pointer-events: none;
  }
  @media (max-width: 699px) {
    ol {
      grid-auto-columns: 176px;
      column-gap: 12px;
    }
  }
</style>
