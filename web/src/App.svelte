<script lang="ts">
  import { onMount } from 'svelte';
  import Viewer from './pages/Viewer.svelte';
  import Admin from './pages/Admin.svelte';
  import Overview from './pages/Overview.svelte';
  import Events from './pages/Events.svelte';
  import Archive from './pages/Archive.svelte';
  import AppBar from './components/AppBar.svelte';
  import TabBar from './components/TabBar.svelte';
  import { ArchiveStore } from '$lib/archive.svelte';
  import { LiveStore } from '$lib/live.svelte';
  import { deepInRound } from '$shared/archive';
  import { unknownTour } from '$shared/events';
  import {
    ARCHIVE_HASH,
    backHash,
    eventRoundHash,
    homeHash,
    isPast,
    layoutOf,
    navLinks,
    overviewToggle,
    parseHash,
    refOf,
    resolveRoute,
    routeTour,
    switchHref,
    type LastBoard,
  } from '$shared/route';
  import { adminTitle, archiveTitle, eventsTitle, overviewTitle } from '$shared/title';
  import type { Board } from '$shared/types';
  import { boardState, selectedBoard } from '$shared/viewer';

  const DEEP_REFETCH_MS = 15_000;

  // Hash router: see shared/route.ts. One LiveStore (one EventSource) for every page, bound to the stream tour.
  let hash = $state(location.hash);
  const parsed = $derived(parseHash(hash));
  // An old form (`#/archive/T/R…`) is replaced by its new one, the query kept.
  $effect(() => {
    const to = parsed.redirect;
    if (!to) return;
    history.replaceState(null, '', to);
    hash = to;
  });
  const store = new LiveStore();
  // Bare `#/` is the Events list once more than one Event is registered (see resolveRoute).
  // The list-or-Viewer choice for bare `#/` is made once per navigation, at the first snapshot: an Event added or
  // removed later must not swap the screen under a Viewer.
  let nav = $state(0);
  let latched: { nav: number; list: boolean } | null = null;
  const route = $derived.by(() => {
    const n = store.events.length;
    if (latched && latched.nav !== nav) latched = null;
    if (!latched && n > 0) latched = { nav, list: n > 1 };
    return resolveRoute(parsed, n, latched?.list ?? null);
  });
  const multi = $derived(store.events.length > 1);
  // Streaming params (`?chrome=0&…`): kept verbatim by every link and URL update.
  const layout = $derived(layoutOf(parsed.params));
  const query = $derived(hash.includes('?') ? hash.slice(hash.indexOf('?')) : '');
  $effect(() => {
    document.documentElement.classList.toggle('transparent', layout.transparent);
  });
  const archive = new ArchiveStore(() => store.snap); // the stream's Queue is site-wide: it has every deep request

  // A named Round (`#/e/T/r/R…`) is live when it is its Event's Current Round, else past (from the Archive). Which one
  // is known from the first snapshot (the Event list is site-wide); until then the page waits.
  let known = $state(false);
  $effect(() => {
    if (store.snap) known = true;
  });
  const at = $derived(refOf(route));
  const named = $derived(at?.roundId != null);
  const past = $derived(known && isPast(route, store.events));

  // The stream's Event: the tourId of the last live Event-scoped route (sticky across Admin, the Archive and past
  // Rounds). Computed with the route, not in an effect, so the Viewer never rewrites the new Event's hash with the old
  // Event's. null = the Primary.
  let lastTour: string | null = null;
  const tour = $derived.by(() => {
    const t = named && !known ? undefined : routeTour(route, past);
    if (t !== undefined) lastTour = t;
    return lastTour;
  });
  // Reads only `tour` (a primitive): reconnects only when the Event changes.
  $effect(() => store.connect(tour));
  const ready = $derived(store.tour === tour);
  const notFollowed = $derived(
    (route.page === 'viewer' || route.page === 'round') && !past && ready && unknownTour(store.snap, tour),
  );

  // The page's store: the archived Round on a past Round, else the live stream.
  const shown = $derived(past ? archive : store);
  let last = $state<LastBoard | null>(null);
  $effect(() => {
    if (route.page === 'viewer') last = { tour: route.tourId, round: route.roundId, board: route.board };
  });
  // Where `o` returns to from the overview: the last Board seen in this Event (or named Round), else its default Board
  // (the first Tracked one; board 1 may be untracked).
  const firstBoard = (boards: readonly Board[] = []) => selectedBoard(boards, null)?.board ?? 1;
  const back = $derived(
    (named && at
      ? backHash(last, at.tourId, firstBoard(shown.snap?.round?.boards), at.roundId)
      : backHash(last, tour, multi && ready ? firstBoard(store.snap?.round?.boards) : null)) + query,
  );

  // The past Round on screen: one fetch per Round; every Board, with its analysis as of the swap (none: imported).
  $effect(() => {
    if (past && at?.tourId && at.roundId) archive.load(at.tourId, at.roundId);
  });
  // While deep analysis writes the Round on screen, fetch it again every 15 s, and once more when its requests end. A
  // boolean, so the Queue frames of every Job start don't restart the timer.
  const deepHere = $derived(past && deepInRound(store.snap?.queue.deep, archive.snap?.round));
  $effect(() => {
    if (!deepHere) return;
    const timer = setInterval(() => archive.refresh(), DEEP_REFETCH_MS);
    return () => {
      clearInterval(timer);
      if (past) archive.refresh(); // its last plies; a no-op while another Round loads
    };
  });

  // Navigation (hidden under ?chrome=0): the sections, and what is on screen.
  const links = $derived(navLinks(route, back, query, tour, multi, past));
  const here = $derived(
    route.page === 'events'
      ? { kind: 'live' as const, event: null, round: null, live: false }
      : past && at?.tourId && at.roundId
        ? {
            kind: 'archived' as const,
            event: archive.snap?.event?.name ?? null,
            round: archive.snap?.round?.name ?? null,
            roundHref: eventRoundHash(at.tourId, at.roundId) + query,
            board: route.page === 'viewer' ? route.board : null,
          }
        : {
            kind: 'live' as const,
            event: store.snap?.event?.name ?? null,
            round: store.snap?.round?.name ?? null,
            live: !!store.snap?.round?.boards.some((b) => b.tracked && boardState(b) === 'live'), // as EventSummary.live
          },
  );

  // Tab titles; the Viewer sets its own (it has the game and its eval).
  $effect(() => {
    if (route.page === 'viewer') return;
    document.title =
      route.page === 'events'
        ? eventsTitle()
        : route.page === 'admin'
          ? adminTitle()
          : route.page === 'archive'
            ? archiveTitle()
            : overviewTitle(shown.snap?.round?.name ?? null, shown.snap?.event?.name ?? null);
  });

  onMount(() => {
    const onHashChange = () => {
      hash = location.hash;
      nav++; // also when the hash text is unchanged: the Viewer's replaceState does not update `hash`
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  });

  /** `o`: Viewer ↔ overview. Same guards as the Viewer's keys. */
  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (
      (e.key !== 'o' && e.key !== 'O') ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      t?.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')
    )
      return;
    const to = overviewToggle(route, back, query);
    if (to !== null) location.hash = to;
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="app">
  {#if layout.chrome}
    <AppBar
      {links}
      {here}
      stream={store.snap?.stream ?? null}
      connected={store.connected}
      events={store.events}
      current={store.snap?.event?.tourId ?? null}
      switchTo={(t) => switchHref(route, t, query)}
      showSwitch={multi && route.page !== 'events'}
    />
  {/if}
  <div class="page">
    {#if route.page === 'admin'}
      <Admin {store} />
    {:else if route.page === 'events'}
      <Events {store} {query} />
    {:else if route.page === 'round' || route.page === 'viewer'}
      {#if named && !known}
        <main class="message">Connecting…</main>
      {:else if past && at?.tourId && at.roundId}
        {@const ctx = { tourId: at.tourId, roundId: at.roundId }}
        {#if archive.error}
          <main class="message"><p>{archive.error} · <a href={ARCHIVE_HASH}>Archive</a></p></main>
        {:else if route.page === 'round'}
          <Overview store={archive} {ctx} {layout} {query} />
        {:else}
          <Viewer store={archive} board={route.board} ply={route.ply} {layout} {query} {ctx} />
        {/if}
      {:else}
        {#key tour}
          {#if !ready}
            <main class="message">Connecting…</main>
          {:else if notFollowed}
            <main class="message">
              <p>
                This Event is not followed · <a href={homeHash(null) + query}>Live</a> ·
                <a href={ARCHIVE_HASH}>Archive</a>
              </p>
            </main>
          {:else if route.page === 'round'}
            <Overview {store} {layout} {query} tourId={route.tourId} roundId={route.roundId} />
          {:else}
            <Viewer
              {store}
              board={route.board}
              ply={route.ply}
              {layout}
              {query}
              tourId={route.tourId}
              roundId={route.roundId}
            />
          {/if}
        {/key}
      {/if}
    {:else if route.page === 'archive'}
      <Archive />
    {/if}
  </div>
  {#if layout.chrome}<TabBar {links} />{/if}
</div>

<style>
  /* One screen high: the bars stay put and each page scrolls inside .page. */
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
  }
  .page {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
  }
  .message {
    display: grid;
    place-items: center;
    height: 100%;
    font-size: 32px;
    color: var(--muted);
  }
  .message a {
    color: var(--accent);
  }
</style>
