<script lang="ts">
  import type { RoundOption } from '$shared/events';

  // An Event's Rounds as options (the Round picker's dropdown and the phone's bottom sheet).
  const { options, query }: { options: RoundOption[]; query: string } = $props();
</script>

<div class="list" role="listbox" aria-label="Rounds">
  {#each options as r (r.roundId)}
    <a role="option" href={r.href + query} aria-selected={r.selected}>
      <span class="what"><b>{r.name}</b><span>{r.meta}</span></span>
      {#if r.chip}<span class="chip" class:live={r.chip.live}>{r.chip.text}</span>{/if}
    </a>
  {:else}
    <p class="none">No other Rounds</p>
  {/each}
</div>

<style>
  a {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 6px 10px;
    border-radius: var(--radiusS);
    color: var(--text);
    text-decoration: none;
  }
  a:hover {
    background: var(--surface3);
  }
  a[aria-selected='true'] {
    background: var(--accentBg);
  }
  .what {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .what b {
    font-weight: 600;
  }
  .what span {
    color: var(--muted);
    font-size: 12px;
  }
  .chip {
    color: var(--text2);
    font: 600 12px var(--fontMono);
  }
  .chip.live {
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--liveBg);
    color: var(--liveText);
    font: 700 11px var(--fontUi);
    letter-spacing: 0.04em;
  }
  .none {
    margin: 8px 10px;
    color: var(--muted);
  }
</style>
