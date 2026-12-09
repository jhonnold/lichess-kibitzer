<script lang="ts">
  import { prefs } from '$lib/prefs.svelte';
  import type { RoundOption } from '$shared/events';
  import { ADMIN_HASH, type Layout } from '$shared/route';
  import BottomSheet from './BottomSheet.svelte';
  import RoundList from './RoundList.svelte';

  // The phone's top bar on an Event page (<700px): the Event, the Round picker (a bottom sheet), Flip in Game view and
  // a ⋯ menu (Arrows, Open on Lichess, Admin).
  type Props = {
    event: string | null;
    round: string | null;
    chip: 'live' | 'finished' | null;
    options: RoundOption[];
    game: boolean; // Game view
    lichess: string | null;
    layout: Layout;
    query: string;
  };
  const { event, round, chip, options, game, lichess, layout, query }: Props = $props();
  let sheet = $state(false);
  let more = $state(false);
  let menu = $state<HTMLElement>();
  const arrowsOn = $derived(layout.arrows ? layout.arrows !== 'off' : prefs.arrows);
  function onDoc(e: MouseEvent) {
    if (more && menu && !menu.contains(e.target as Node)) more = false;
  }
  function onKey(e: KeyboardEvent) {
    if (more && e.key === 'Escape') more = false;
  }
</script>

<svelte:document onclick={onDoc} />
<svelte:window onkeydown={onKey} onhashchange={() => (more = false)} />

<header>
  <span class="where">
    <span class="event">{event ?? ''}</span>
    {#if round}
      <button type="button" class="round" aria-haspopup="dialog" onclick={() => (sheet = true)}>
        {round}
        {#if chip === 'live'}<span class="chip live"><i></i>LIVE</span>{/if}
        {#if chip === 'finished'}<span class="chip">FINISHED</span>{/if}
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
    {/if}
  </span>
  {#if game}
    <button
      type="button"
      class="icon"
      aria-label="Flip board"
      aria-pressed={layout.flip ?? prefs.flipped}
      onclick={() => prefs.flip()}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />
      </svg>
    </button>
  {/if}
  <div class="moreWrap" bind:this={menu}>
    <button
      type="button"
      class="icon"
      aria-label="More: arrows, Lichess, Admin"
      aria-haspopup="menu"
      aria-expanded={more}
      onclick={() => (more = !more)}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" />
      </svg>
    </button>
    {#if more}
      <div class="menu" role="menu">
        {#if game}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={arrowsOn}
            onclick={() => {
              prefs.toggleArrows();
              more = false;
            }}
          >
            Engine arrows <span class="state">{arrowsOn ? 'On' : 'Off'}</span>
          </button>
        {/if}
        {#if lichess}<a role="menuitem" href={lichess} target="_blank" rel="noopener">Open on Lichess ↗</a>{/if}
        <a role="menuitem" href={ADMIN_HASH}>Admin</a>
      </div>
    {/if}
  </div>
</header>

{#if sheet}
  <BottomSheet label="Choose a round" title="Rounds" subtitle={event} onclose={() => (sheet = false)}>
    <div class="rounds"><RoundList {options} {query} /></div>
    <a class="all" href={`#/${query}`}>All events and past rounds →</a>
  </BottomSheet>
{/if}

<style>
  header {
    display: none;
  }
  @media (max-width: 699px) {
    header {
      display: flex;
      flex: none;
      align-items: center;
      gap: 4px;
      height: 52px;
      padding: 0 8px 0 12px;
      border-bottom: 1px solid var(--line);
      background: var(--surface2);
    }
  }
  .where {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .event {
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .round {
    display: inline-flex;
    align-self: flex-start;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: 700 15px var(--fontUi);
    white-space: nowrap;
    cursor: pointer;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--surface3);
    color: var(--text2);
    font-size: 10px;
    letter-spacing: 0.04em;
  }
  .chip.live {
    background: var(--liveBg);
    color: var(--liveText);
  }
  .chip i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--live);
  }
  .icon {
    display: grid;
    flex: none;
    place-items: center;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: var(--radiusS);
    background: none;
    color: var(--text2);
    cursor: pointer;
  }
  .icon[aria-pressed='true'] {
    background: var(--accentBg);
    color: var(--text);
  }
  .moreWrap {
    position: relative;
  }
  .menu {
    position: absolute;
    top: 44px;
    right: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    width: 220px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }
  .menu a,
  .menu button {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--radiusS);
    background: none;
    color: var(--text);
    font: 500 14px var(--fontUi);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }
  .state {
    margin-left: auto;
    color: var(--muted);
  }
  .rounds {
    padding: 6px 8px 12px;
    overflow-y: auto;
  }
  .all {
    display: block;
    padding: 14px 16px 22px;
    border-top: 1px solid var(--line);
    color: var(--accent);
    font-weight: 600;
    text-decoration: none;
  }
</style>
