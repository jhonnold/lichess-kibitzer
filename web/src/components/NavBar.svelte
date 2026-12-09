<script lang="ts">
  import { liveMenu } from '$shared/events';
  import { ADMIN_HASH } from '$shared/route';
  import type { EventSummary, StreamStatus } from '$shared/types';

  // The global bar (≥700px): logo, Events, the "Live now" menu, connection status, Admin. On a phone only the logo and
  // the status stay (the tab bar at the bottom has the sections).
  type Props = {
    page: 'events' | 'admin' | 'event';
    events: EventSummary[];
    current: string | null; // the Event on screen (ticked in the menu)
    stream: StreamStatus | null;
    connected: boolean;
    query: string;
    switchTo: (tourId: string) => string;
    phone: boolean; // shown on a phone too (an Event page has the phone bar instead)
  };
  const { page, events, current, stream, connected, query, switchTo, phone }: Props = $props();
  const items = $derived(liveMenu(events, current));

  let open = $state(false);
  let menu = $state<HTMLElement>();
  const close = () => (open = false);
  function onDoc(e: MouseEvent) {
    if (open && menu && !menu.contains(e.target as Node)) close();
  }
  function onKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') close();
  }
  const status = $derived(
    !connected
      ? { bad: true, text: 'Reconnecting', title: 'Reconnecting to the server' }
      : stream === 'reconnecting'
        ? { bad: true, text: 'Lichess reconnecting', title: 'Lichess stream reconnecting' }
        : {
            bad: false,
            text: 'Connected',
            title: stream === 'connected' ? 'Server and Lichess stream connected' : 'Server connected',
          },
  );
</script>

<svelte:document onclick={onDoc} />
<svelte:window onkeydown={onKey} onhashchange={close} />

<header class:phone>
  <a class="logo" href={`#/${query}`}>
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <rect x="1" y="1" width="20" height="20" rx="5" fill="none" stroke="currentColor" stroke-width="1.6" />
      <rect x="5" y="5" width="6" height="6" fill="currentColor" />
      <rect x="11" y="11" width="6" height="6" fill="currentColor" />
    </svg>
    <span>Kibitzer</span>
  </a>
  <a class="tab wide" href={`#/${query}`} aria-current={page === 'events' ? 'page' : undefined}>Events</a>
  <div class="menuWrap wide" bind:this={menu}>
    <button type="button" class="liveBtn" aria-haspopup="menu" aria-expanded={open} onclick={() => (open = !open)}>
      <i class:on={items.length > 0}></i>Live now <span class="count">{items.length}</span>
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
      <div class="menu" role="menu">
        {#if items.length}
          <p class="head">LIVE NOW</p>
          {#each items as it (it.tourId)}
            <a role="menuitem" href={switchTo(it.tourId)} class:current={it.current}>
              <i></i>
              <span class="what"><b>{it.name}</b><span>{it.detail}</span></span>
              {#if it.current}
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--accent)"
                  stroke-width="2.4"
                  aria-label="Current"
                >
                  <path d="M5 12l5 5L20 7" />
                </svg>
              {/if}
            </a>
          {/each}
          <div class="sep"></div>
        {/if}
        <a role="menuitem" class="all" href={`#/${query}`}>All events and past rounds →</a>
      </div>
    {/if}
  </div>
  <span class="fill"></span>
  <span class="status" title={status.title}>
    <i class:bad={status.bad}></i><span class="label">{status.text}</span>
  </span>
  <a class="tab" href={ADMIN_HASH} aria-label="Admin" aria-current={page === 'admin' ? 'page' : undefined}>
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" /><path
        d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"
      />
    </svg><span class="label">Admin</span>
  </a>
</header>

<style>
  header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    height: 48px;
    padding: 0 16px;
    border-bottom: 1px solid var(--line);
    background: var(--surface2);
  }
  a {
    color: inherit;
    text-decoration: none;
  }
  .logo {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-right: 16px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .logo svg {
    color: var(--accent);
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 48px;
    padding: 0 10px;
    border-bottom: 2px solid transparent;
    color: var(--muted);
    font-weight: 600;
  }
  .tab:hover {
    color: var(--text);
  }
  .tab[aria-current='page'] {
    border-bottom-color: var(--accent);
    color: var(--text);
  }
  .menuWrap {
    position: relative;
  }
  .liveBtn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: var(--radiusS);
    background: var(--bg);
    color: var(--text);
    font: 600 13px var(--fontUi);
    cursor: pointer;
  }
  .liveBtn:hover {
    border-color: var(--muted);
  }
  i {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--dim);
  }
  i.on,
  .menu i {
    background: var(--live);
  }
  .count {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--liveBg);
    color: var(--liveText);
    font-size: 12px;
  }
  .menu {
    position: absolute;
    top: 38px;
    left: 0;
    z-index: 20;
    width: 380px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }
  .head {
    margin: 6px 10px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }
  .menu a {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--radiusS);
  }
  .menu a:hover {
    background: var(--surface3);
  }
  .menu a.current {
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
  .sep {
    height: 1px;
    margin: 6px 4px;
    background: var(--line);
  }
  .menu a.all {
    display: block;
    color: var(--accent);
    font-weight: 600;
  }
  .fill {
    flex: 1;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: 8px;
    color: var(--muted);
    font-size: 13px;
  }
  .status i {
    background: var(--ok);
  }
  .status i.bad {
    background: var(--live);
  }
  /* Phone: the tab bar at the bottom has the sections. */
  @media (max-width: 699px) {
    header {
      height: var(--barH);
      padding: 0 12px;
    }
    header:not(.phone) {
      display: none;
    }
    .wide,
    .label {
      display: none;
    }
    .tab {
      height: var(--barH);
    }
    .status {
      margin-right: 0;
    }
  }
</style>
