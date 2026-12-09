<script lang="ts">
  import { onMount } from 'svelte';
  import Viewer from './pages/Viewer.svelte';
  import Admin from './pages/Admin.svelte';
  import Overview from './pages/Overview.svelte';
  import Events from './pages/Events.svelte';
  import EventHeader from './components/EventHeader.svelte';
  import NavBar from './components/NavBar.svelte';
  import PhoneBar from './components/PhoneBar.svelte';
  import TabBar from './components/TabBar.svelte';
  import { ArchiveStore, IndexStore } from '$lib/archive.svelte';
  import { LiveStore } from '$lib/live.svelte';
  import { deepInRound } from '$shared/archive';
  import { roundOptions, unknownTour } from '$shared/events';
  import {
    backHash,
    homeHash,
    isPast,
    layoutOf,
    navLinks,
    overviewHref,
    overviewToggle,
    parseHash,
    refOf,
    roundHash,
    routeTour,
    switchHref,
    type LastBoard,
  } from '$shared/route';
  import { adminTitle, eventsTitle, overviewTitle } from '$shared/title';
  import type { Board } from '$shared/types';
  import { lichessUrl, selectedBoard } from '$shared/viewer';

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
  const route = $derived(parsed.route);
  // Streaming params (`?chrome=0&…`): kept verbatim by every link and URL update.
  const layout = $derived(layoutOf(parsed.params));
  const query = $derived(hash.includes('?') ? hash.slice(hash.indexOf('?')) : '');
  $effect(() => {
    document.documentElement.classList.toggle('transparent', layout.transparent);
  });
  const archive = new ArchiveStore(() => store.snap); // the stream's Queue is site-wide: it has every deep request
  // The archive index (Events page, Round picker), fetched again whenever an Event's Current Round changes.
  const index = new IndexStore();
  const indexKey = $derived(store.events.map((e) => `${e.tourId}/${e.round?.roundId ?? ''}`).join(','));
  $effect(() => {
    if (store.snap) index.load(indexKey);
  });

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
  // (the first Tracked one; board 1 may be untracked). The Primary's home is the Events page: its first Tracked Board.
  // From the Events page the Game and Overview links open the Primary.
  const firstBoard = (boards: readonly Board[] = []) => selectedBoard(boards, null)?.board ?? 1;
  const primary = $derived(store.events.find((e) => e.primary) ?? null);
  const navTour = $derived(route.page === 'events' ? null : tour);
  const back = $derived(
    (named && at
      ? backHash(last, at.tourId, firstBoard(shown.snap?.round?.boards), at.roundId)
      : backHash(last, navTour, navTour === null ? (primary?.top[0]?.board ?? null) : null)) + query,
  );
  const overview = $derived(overviewHref(at ?? { tourId: navTour, roundId: null }) + query);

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

  // Navigation (hidden under ?chrome=0): the sections (phone tab bar), and the Event header of an Event page.
  const links = $derived(navLinks(route, back, overview, query));
  // The Event on screen: the route's, else (the Primary's forms) the stream's.
  const eventId = $derived(at?.tourId ?? (ready ? (store.snap?.event?.tourId ?? null) : null));
  const summary = $derived(store.events.find((e) => e.tourId === eventId) ?? null);
  const header = $derived.by(() => {
    if (!at || !eventId || (!past && (!ready || notFollowed))) return null;
    const snap = shown.snap;
    const game = route.page === 'viewer';
    const boards = snap?.round?.boards ?? [];
    const sel = game ? selectedBoard(boards, route.board) : null;
    return {
      event: snap?.event?.name ?? summary?.name ?? index.of(eventId)?.name ?? null,
      round: snap?.round?.name ?? null,
      // LIVE while a Tracked game is played; FINISHED for a past Round, or a Current Round whose every game has a result
      chip:
        past || (!summary?.live && boards.length > 0 && boards.every((b) => b.result !== '*'))
          ? ('finished' as const)
          : summary?.live
            ? ('live' as const)
            : null,
      options: roundOptions(eventId, summary, index.of(eventId), past ? at.roundId : null, game),
      liveLink:
        past && summary?.live && summary.round
          ? { text: `${summary.round.name} is live →`, href: (game ? homeHash(eventId) : roundHash(eventId)) + query }
          : null,
      view: route.page === 'viewer' ? ('board' as const) : ('round' as const),
      row:
        sel && snap?.round
          ? {
              boards,
              selected: sel.board,
              ctx: past ? { tourId: eventId, roundId: at.roundId! } : null,
              tourId: route.page === 'viewer' ? route.tourId : null,
              roundId: route.page === 'viewer' ? route.roundId : null,
              lichess: lichessUrl(snap.round.roundId, sel.id),
            }
          : null,
    };
  });

  // Tab titles; the Viewer sets its own (it has the game and its eval).
  $effect(() => {
    if (route.page === 'viewer') return;
    document.title =
      route.page === 'events'
        ? eventsTitle()
        : route.page === 'admin'
          ? adminTitle()
          : overviewTitle(shown.snap?.round?.name ?? null, shown.snap?.event?.name ?? null);
  });

  onMount(() => {
    const onHashChange = () => (hash = location.hash);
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
    <NavBar
      page={route.page === 'events' || route.page === 'admin' ? route.page : 'event'}
      events={store.events}
      current={eventId}
      stream={store.snap?.stream ?? null}
      connected={store.connected}
      {query}
      switchTo={(t) => switchHref(route, t, query)}
      phone={!header}
    />
    {#if header}
      <EventHeader {...header} {overview} game={back} {layout} {query} />
      <PhoneBar
        event={header.event}
        round={header.round}
        chip={header.chip}
        options={header.options}
        game={header.view === 'board'}
        lichess={header.row?.lichess ?? null}
        {layout}
        {query}
      />
    {/if}
  {/if}
  <div class="page">
    {#if route.page === 'admin'}
      <Admin {store} />
    {:else if route.page === 'events'}
      <Events {store} {index} {query} />
    {:else if route.page === 'round' || route.page === 'viewer'}
      {#if named && !known}
        <main class="message">Connecting…</main>
      {:else if past && at?.tourId && at.roundId}
        {@const ctx = { tourId: at.tourId, roundId: at.roundId }}
        {#if archive.error}
          <main class="message"><p>{archive.error} · <a href={`#/${query}`}>Events</a></p></main>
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
                This Event is not followed · <a href={`#/${query}`}>Events</a>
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
