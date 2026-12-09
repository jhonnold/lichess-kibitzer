<script lang="ts">
  import type { Snippet } from 'svelte';

  // A sheet from the bottom of the screen (phone), over a dimmed page; the backdrop, Close, Escape or a navigation
  // closes it.
  type Props = { label: string; title: string; subtitle?: string | null; onclose: () => void; children: Snippet };
  const { label, title, subtitle = null, onclose, children }: Props = $props();
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') onclose();
  }
</script>

<svelte:window onkeydown={onKey} onhashchange={onclose} />

<div class="backdrop" aria-hidden="true" onclick={onclose}></div>
<div class="sheet" role="dialog" aria-modal="true" aria-label={label}>
  <span class="grip" aria-hidden="true"></span>
  <div class="head">
    <span class="titles">
      {#if subtitle}<span class="sub">{subtitle}</span>{/if}
      <b>{title}</b>
    </span>
    <button type="button" class="close" aria-label="Close" onclick={onclose}>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  </div>
  {@render children()}
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgba(0, 0, 0, 0.6);
  }
  .sheet {
    position: fixed;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 41;
    display: flex;
    flex-direction: column;
    max-height: 75dvh;
    padding-bottom: env(safe-area-inset-bottom);
    border-top: 1px solid var(--line);
    border-radius: 14px 14px 0 0;
    background: var(--surface);
  }
  .grip {
    align-self: center;
    width: 36px;
    height: 4px;
    margin: 8px 0 4px;
    border-radius: 2px;
    background: var(--dim);
  }
  .head {
    display: flex;
    align-items: center;
    padding: 6px 16px 10px;
    border-bottom: 1px solid var(--line);
  }
  .titles {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .sub {
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .titles b {
    font-size: 17px;
  }
  .close {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: var(--radiusS);
    background: var(--surface3);
    color: var(--text2);
    cursor: pointer;
  }
</style>
