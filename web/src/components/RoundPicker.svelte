<script lang="ts">
  import type { RoundOption } from '$shared/events';

  // The Round picker: a button naming the Round on screen, opening the Event's Rounds (Current Round first, then the
  // past ones, newest first).
  type Props = { label: string; chip: 'live' | 'finished' | null; options: RoundOption[]; query: string };
  const { label, chip, options, query }: Props = $props();
  let open = $state(false);
  let wrap = $state<HTMLElement>();
  const close = () => (open = false);
  function onDoc(e: MouseEvent) {
    if (open && wrap && !wrap.contains(e.target as Node)) close();
  }
  function onKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') close();
  }
</script>

<svelte:document onclick={onDoc} />
<svelte:window onkeydown={onKey} onhashchange={close} />

<div class="wrap" bind:this={wrap}>
  <button type="button" aria-haspopup="listbox" aria-expanded={open} onclick={() => (open = !open)}>
    {label}
    {#if chip === 'live'}<span class="chip live"><i></i>LIVE</span>{/if}
    {#if chip === 'finished'}<span class="chip">FINISHED</span>{/if}
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  </button>
  {#if open}
    <div class="list" role="listbox" aria-label="Rounds">
      {#each options as r (r.roundId)}
        <a role="option" href={r.href + query} aria-selected={r.selected}>
          <span class="what"><b>{r.name}</b><span>{r.meta}</span></span>
          {#if r.chip}<span class="chip" class:live={r.chip.live} class:result={!r.chip.live}>{r.chip.text}</span>{/if}
        </a>
      {:else}
        <p class="none">No other Rounds</p>
      {/each}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: var(--radiusS);
    background: var(--surface2);
    color: var(--text);
    font: 600 13px var(--fontUi);
    white-space: nowrap;
    cursor: pointer;
  }
  button:hover {
    border-color: var(--muted);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--surface3);
    color: var(--text2);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .chip.live {
    background: var(--liveBg);
    color: var(--liveText);
  }
  .chip.result {
    font: 600 11px var(--fontMono);
    letter-spacing: 0;
  }
  i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--live);
  }
  .list {
    position: absolute;
    top: 38px;
    left: 0;
    z-index: 20;
    width: 340px;
    max-width: calc(100vw - 32px);
    max-height: 60vh;
    padding: 6px;
    overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }
  a {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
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
  .none {
    margin: 8px 10px;
    color: var(--muted);
  }
</style>
