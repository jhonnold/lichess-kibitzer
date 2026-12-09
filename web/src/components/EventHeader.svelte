<script lang="ts">
  import { prefs } from '$lib/prefs.svelte';
  import type { ArchiveCtx } from '$shared/archive';
  import { prevNextGame, type RoundOption } from '$shared/events';
  import { boardHref, type Layout } from '$shared/route';
  import type { Board } from '$shared/types';
  import BoardStrip from './BoardStrip.svelte';
  import RoundPicker from './RoundPicker.svelte';

  // Below the global bar on every Event page: where you are (Events / Event, the Round picker), Overview | Game, and in
  // Game view the games of the Round with the board tools.
  interface GameRow {
    boards: Board[];
    selected: number; // the Board on screen
    ctx: ArchiveCtx | null; // a past Round
    tourId: string | null; // the route's
    roundId: string | null;
    lichess: string | null; // the game on Lichess
  }
  type Props = {
    event: string | null;
    round: string | null;
    chip: 'live' | 'finished' | null;
    options: RoundOption[];
    liveLink: { text: string; href: string } | null; // on a past Round: back to the Event's live Round
    view: 'round' | 'board';
    overview: string; // hrefs of the two tabs, with the query
    game: string;
    row: GameRow | null; // Game view only
    layout: Layout;
    query: string;
  };
  const { event, round, chip, options, liveLink, view, overview, game, row, layout, query }: Props = $props();

  const steps = $derived(row ? prevNextGame(row.boards, row.selected) : { prev: null, next: null });
  const hrefOf = (n: number) =>
    boardHref(
      { tourId: row?.ctx?.tourId ?? row?.tourId ?? null, roundId: row?.ctx?.roundId ?? row?.roundId ?? null },
      n,
    ) + query;
  const flipped = $derived(layout.flip ?? prefs.flipped);
  const arrowsOn = $derived(layout.arrows ? layout.arrows !== 'off' : prefs.arrows);

  /** `[` `]`: previous / next game. Same guards as the Viewer's keys. */
  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (
      !row ||
      (e.key !== '[' && e.key !== ']') ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      t?.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')
    )
      return;
    const n = e.key === '[' ? steps.prev : steps.next;
    if (n !== null) location.hash = hrefOf(n);
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet chev(d: string)}
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.4"
    aria-hidden="true"
  >
    <path {d} />
  </svg>
{/snippet}

<div class="header">
  <div class="top">
    <nav class="crumbs" aria-label="Breadcrumb">
      <a href={`#/${query}`}>Events</a>
      <span class="sep">/</span>
      <h1>{event ?? ''}</h1>
    </nav>
    {#if round}<RoundPicker label={round} {chip} {options} {query} />{/if}
    {#if liveLink}<a class="liveLink" href={liveLink.href}><i></i>{liveLink.text}</a>{/if}
    <span class="fill"></span>
    <div class="tabs" role="tablist" aria-label="View">
      <a role="tab" href={overview} aria-selected={view === 'round'} title="Overview (o)">Overview</a>
      <a role="tab" href={game} aria-selected={view === 'board'} title="Game (o)">Game</a>
    </div>
  </div>
  {#if row}
    <div class="games">
      {#if steps.prev !== null}
        <a class="btn" href={hrefOf(steps.prev)} aria-label="Previous game ([)" title="Previous game ([)">
          {@render chev('M15 6l-6 6 6 6')}
        </a>
      {:else}
        <span class="btn off" aria-hidden="true">{@render chev('M15 6l-6 6 6 6')}</span>
      {/if}
      <BoardStrip
        boards={row.boards}
        selected={row.selected}
        ctx={row.ctx}
        {query}
        tourId={row.tourId}
        roundId={row.roundId}
      />
      {#if steps.next !== null}
        <a class="btn" href={hrefOf(steps.next)} aria-label="Next game (])" title="Next game (])">
          {@render chev('M9 6l6 6-6 6')}
        </a>
      {:else}
        <span class="btn off" aria-hidden="true">{@render chev('M9 6l6 6-6 6')}</span>
      {/if}
      <span class="rule"></span>
      <button
        type="button"
        class="btn tool"
        aria-label="Flip board"
        title="Flip board (f)"
        aria-pressed={flipped}
        onclick={() => prefs.flip()}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4" />
        </svg>
      </button>
      <button
        type="button"
        class="btn tool"
        aria-label="Engine arrows"
        title="Engine arrows (a)"
        aria-pressed={arrowsOn}
        onclick={() => prefs.toggleArrows()}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M5 19L19 5M9 5h10v10" />
        </svg>
      </button>
      {#if row.lichess}
        <a
          class="btn tool"
          href={row.lichess}
          target="_blank"
          rel="noopener"
          aria-label="Open on Lichess"
          title="Open on Lichess"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />
          </svg>
        </a>
      {/if}
    </div>
  {/if}
</div>

<style>
  .header {
    flex: none;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    padding: 10px 16px 0;
  }
  a {
    color: var(--muted);
    text-decoration: none;
  }
  a:hover {
    color: var(--text);
  }
  .crumbs {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: 13px;
  }
  .sep {
    color: var(--dim);
  }
  h1 {
    margin: 0;
    overflow: hidden;
    color: var(--text);
    font-size: 18px;
    font-weight: 700;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .liveLink {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--liveText);
    font-size: 13px;
    font-weight: 600;
  }
  .liveLink i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--live);
  }
  .fill {
    flex: 1;
  }
  .tabs {
    display: flex;
    align-self: flex-end;
    gap: 4px;
  }
  .tabs a {
    display: flex;
    align-items: center;
    height: 36px;
    padding: 0 14px;
    border-bottom: 2px solid transparent;
    font-weight: 600;
  }
  .tabs a[aria-selected='true'] {
    border-bottom-color: var(--accent);
    color: var(--text);
  }
  .games {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-top: 1px solid var(--surface3);
    background: var(--surface2);
  }
  .btn {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    border: 1px solid var(--line);
    border-radius: var(--radiusS);
    background: var(--bg);
    color: var(--text);
    cursor: pointer;
  }
  .btn:hover {
    border-color: var(--muted);
    color: var(--text);
  }
  .btn.off {
    color: var(--dim);
    cursor: default;
  }
  .btn.off:hover {
    border-color: var(--line);
  }
  .tool {
    width: 36px;
  }
  .tool[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accentBg);
  }
  .rule {
    flex: none;
    width: 1px;
    height: 24px;
    margin: 0 4px;
    background: var(--line);
  }
  /* Phone: the tab bar at the bottom has Overview and Game. */
  @media (max-width: 699px) {
    .tabs {
      display: none;
    }
    .top {
      padding: 10px 12px;
    }
    .games {
      padding: 8px 12px;
    }
  }
  /* Middle breakpoint: the games row wraps (the chips take a row of their own). */
  @media (max-width: 1099px) {
    .games {
      flex-wrap: wrap;
    }
    .games > :global(nav) {
      order: -1;
      flex: 1 1 100%;
    }
  }
</style>
