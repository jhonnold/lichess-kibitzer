<script lang="ts">
  import { onMount } from 'svelte';
  import { analyse } from '$shared/analysis';
  import type { Score } from '$shared/accuracy';
  import Board from '../components/Board.svelte';
  import EnginePanel from '../components/EnginePanel.svelte';
  import { engineStats, formatLine, formatScore } from '$lib/format';
  import EvalBar from '../components/EvalBar.svelte';
  import EvalGraph from '../components/EvalGraph.svelte';
  import MoveList from '../components/MoveList.svelte';
  import PlayerBar from '../components/PlayerBar.svelte';
  import { arrows } from '$shared/arrows';
  import { boardHref, homeHash, type Layout } from '$shared/route';
  import { gameTitle } from '$shared/title';
  import type { SnapSource } from '$lib/live.svelte';
  import { session } from '$lib/admin.svelte';
  import { prefs } from '$lib/prefs.svelte';
  import { adminApi, ApiError } from '$lib/admin-api';
  import type { ArchiveCtx } from '$shared/archive';
  import { deepAction, deepSearchAt, type DeepMode } from '$shared/deep';
  import { clockOf } from '$lib/position';
  import type { Color } from '$shared/accuracy';
  import { material } from '$shared/material';
  import {
    back,
    cursorNote,
    cursorView,
    forward,
    jump,
    liveCursor,
    moveNumber,
    playOwn,
    toLive,
    type Cursor,
  } from '$shared/cursor';
  import {
    barScore,
    boardState,
    countdown,
    archivedResult,
    formatResult,
    panelInfo,
    selectedBoard,
    statusLine,
    tickingClock,
    viewerMessage,
  } from '$shared/viewer';

  // ctx: set for an archived Round, which switches the live-only UI off. ply: deep link into the game.
  // layout: streaming params; query: the hash's `?…` part, which every link and URL update keeps.
  type Props = {
    store: SnapSource;
    board: number | null;
    ply?: number | null;
    layout: Layout;
    query?: string;
    ctx?: ArchiveCtx | null;
    tourId?: string | null; // the route's Event (null = the Primary); live Viewer only
    roundId?: string | null; // the route's named Round (`#/e/T/r/R/…`); live Viewer only
  };
  const { store, board, ply = null, layout, query = '', ctx = null, tourId = null, roundId = null }: Props = $props();
  const at = $derived({ tourId: ctx?.tourId ?? tourId, roundId: ctx?.roundId ?? roundId });

  let now = $state(Date.now());
  onMount(() => {
    session.check(); // the Admin's controls (deep analysis)
    const tick = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(tick);
  });

  const snap = $derived(store.snap);
  const boards = $derived(snap?.round?.boards ?? []);
  const game = $derived(selectedBoard(boards, board));
  // Any Board of the Round can be shown; a number the Round lacks falls back to the default Board.
  const missing = $derived(board !== null && !!game && game.board !== board);
  const analysis = $derived(game && analyse(game.plies));
  const bState = $derived(game && boardState(game));
  const upcoming = $derived(bState === 'upcoming');
  const live = $derived(bState === 'live');
  const startsIn = (startsAt: number | null) => {
    const left = countdown(startsAt, now);
    return left === null ? 'starts when Lichess reports it live' : left === 'starting' ? left : `starts in ${left}`;
  };

  // Where the Viewer is in the game. Every normalisation (other Board, retraction, landing on the latest ply) is
  // persisted, so a retract-then-append keeps following; cursorView returns the same object when nothing changed.
  let cursor = $state.raw<Cursor>(liveCursor(''));
  const view = $derived(game && cursorView(cursor, game));
  $effect(() => {
    if (view && view.cursor !== cursor) cursor = view.cursor;
  });

  // The route's ply moves the Cursor only when the route changes (not when the Cursor moves the URL).
  let applied = '';
  $effect(() => {
    if (!game) return;
    const key = `${game.id}/${ply}`;
    if (key === applied) return;
    applied = key;
    if (ply !== null) cursor = jump(liveCursor(game.id), ply, game.plies.length - 1);
  });
  // The URL follows the Cursor (replaceState: no history entries, no hashchange). Live = no ply. The route's Board
  // number is kept (`#/` stays the default Board, a missing n stays n).
  $effect(() => {
    if (!game || !view || applied !== `${game.id}/${ply}`) return;
    const p = view.live ? undefined : view.ply;
    const n = board ?? game.board;
    const want =
      (!ctx && roundId === null && board === null && view.live ? homeHash(tourId) : boardHref(at, n, p)) + query;
    if (location.hash !== want) history.replaceState(null, '', want);
  });

  /** The search of that ply of this Board: a deep lane's on it, else the live Job's (each helper checks the ply). */
  const searchAt = (p: number) => (game && deepSearchAt(snap?.deepSearch, game.id, p)) || (snap?.search ?? null);
  const status = $derived(
    game && view && snap
      ? view.evalPly === null
        ? { state: 'none' as const, text: 'Your moves · no engine' }
        : statusLine(game, view.evalPly, searchAt(view.evalPly), snap.queue)
      : null,
  );
  // Admin: deep analysis of this Board (any Round, once the game is over). The Queue's deep requests are site-wide;
  // the buttons show Stop while one is pending for this Board, Resume and Restart after a partial run.
  const deepReq = $derived(game && snap ? (snap.queue.deep.find((d) => d.boardId === game.id) ?? null) : null);
  const deep = $derived(game && deepAction(game, !!deepReq, !ctx && game.result === '*'));
  let deepBusy = $state(false);
  let deepError = $state<string | null>(null);
  let deepErrorTimer: ReturnType<typeof setTimeout> | undefined;
  /** mode: start (restart) or resume a deep request; null: Stop it. */
  async function deepRequest(mode: DeepMode | null) {
    const round = snap?.round;
    if (!game || !round || deepBusy) return;
    deepBusy = true;
    deepError = null;
    try {
      if (mode === null) await adminApi('DELETE', `/deep/${game.id}`);
      else await adminApi('POST', '/deep', { tourId: round.tourId, roundId: round.roundId, boardId: game.id, mode });
    } catch (e) {
      const code = e instanceof ApiError ? e.status : 0;
      if (code === 401) session.set(false); // the controls go
      const msg = e instanceof Error ? e.message : String(e);
      deepError =
        code === 409
          ? msg.includes('nothing left')
            ? 'Every ply is deep-searched already'
            : 'The game is still on'
          : code === 404
            ? mode === null
              ? 'No deep request for this Board'
              : 'Board not found'
            : msg;
      clearTimeout(deepErrorTimer);
      deepErrorTimer = setTimeout(() => (deepError = null), 5000);
    } finally {
      deepBusy = false;
    }
  }
  const panel = $derived(
    game && view && view.evalPly !== null ? panelInfo(game, view.evalPly, searchAt(view.evalPly)) : null,
  );
  const bar = $derived(game && view && barScore(game, view.ply, searchAt(view.ply)));
  // The tab title: the pairing, with the latest eval while the game is live, or its result.
  $effect(() => {
    if (game && view) {
      document.title = gameTitle(
        game,
        snap?.round?.name ?? null,
        barScore(game, view.latest, searchAt(view.latest)).score,
        !!ctx,
      );
    }
  });
  // The graph's last point shows the running search's score while it is for the latest ply.
  const latestSearch = $derived(view ? searchAt(view.latest) : null);
  const liveScore = $derived<Score | null>(
    game && view && latestSearch?.boardId === game.id && latestSearch.ply === view.latest
      ? (latestSearch.lines[0]?.score ?? null)
      : null,
  );
  // Only a Live Board's clock on the live Cursor ticks (not in the Archive); `now` is server time.
  const ticking = $derived(!ctx && live && !!view?.live);
  const clock = (color: Color) =>
    game && view
      ? view.live
        ? tickingClock(game, color, ticking, now - store.skew)
        : (clockOf(game.plies.slice(0, view.ply + 1), color) ?? game.clocks[color])
      : null;
  const mat = $derived(view && material(view.position.fen));
  const toMove = (color: Color) => !ctx && live && !!view?.live && view.position.turn === color;

  // ?arrows=0|1|evals overrides the stored on/off; evals: an eval tag on each arrow's square.
  const arrowsMode = $derived(layout.arrows ?? (prefs.arrows ? 'on' : 'off'));
  const arrowsOn = $derived(arrowsMode !== 'off');
  // No panel (own moves, a ply without lines) → no arrows.
  const shapes = $derived(arrowsOn && panel && view ? arrows(panel.lines, view.position.turn, panel.main) : []);

  const orientation = $derived((layout.flip ?? prefs.flipped) ? 'black' : 'white');

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      t?.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')
    )
      return;
    if (e.key === 'f' || e.key === 'F') return prefs.flip();
    if (e.key === 'a' || e.key === 'A') return prefs.toggleArrows();
    const next = step(e.key);
    if (!next) return;
    e.preventDefault();
    cursor = next;
  }
  /** Where a step key (or its button) moves the Cursor; null for other keys. */
  function step(key: string): Cursor | null {
    if (!view) return null;
    const c = view.cursor;
    return key === 'ArrowLeft'
      ? back(c, view.latest)
      : key === 'ArrowRight'
        ? forward(c, view.latest)
        : key === 'Home'
          ? jump(c, 0, view.latest)
          : key === 'End'
            ? toLive(c)
            : null;
  }
  const go = (key: string) => {
    const next = step(key);
    if (next) cursor = next;
  };

  // Phone: one panel card at a time (the eval strip above the board has the main engine; the head card stays below).
  type Pane = 'moves' | 'lines' | 'graph';
  let pane = $state<Pane>('moves');
  const panes = $derived<[Pane, string][]>([
    ['moves', 'Moves'],
    ['lines', panel?.lines.length ? `Lines engine · MultiPV ${panel.lines.length}` : 'Lines engine'],
    ['graph', 'Graph'],
  ]);
</script>

<svelte:window onkeydown={onKey} />

{#snippet stepButtons(big: boolean)}
  <div class="steps" class:big>
    {#each [['Home', 'First move', 'M6 5v14M18 6l-8 6 8 6z'], ['ArrowLeft', 'Previous move', 'M15 6l-6 6 6 6'], ['ArrowRight', 'Next move', 'M9 6l6 6-6 6'], ['End', ctx ? 'Last move' : 'Live', 'M18 5v14M6 6l8 6-8 6z']] as [key, label, d] (key)}
      <button type="button" class="step" aria-label={label} title={label} onclick={() => go(key)}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path {d} />
        </svg>
      </button>
    {/each}
  </div>
{/snippet}

{#if !snap}
  <main class="message">{store.connected ? 'Loading…' : 'Connecting…'}</main>
{:else if !game || !analysis || !view || !bar}
  <main class="message">{viewerMessage(snap) ?? 'Nothing live right now'}</main>
{:else}
  {#snippet playerBar(color: Color)}
    <PlayerBar
      player={game[color]}
      {color}
      clock={clock(color)}
      accuracy={analysis[color]}
      toMove={toMove(color)}
      material={mat![color]}
    />
  {/snippet}
  {@const note = view.live
    ? view.latest === 0
      ? 'Start position'
      : `Latest · ${moveNumber(view.latest)} ${game.plies[view.latest].move!.san}`
    : cursorNote(view, game.plies, !!ctx)}
  <main class="viewer" class:nopanel={!layout.panel} class:stream={!layout.chrome}>
    {#if layout.chrome}
      {#if missing || (!ctx && (upcoming || !store.connected || snap.stream === 'reconnecting'))}
        <div class="banners">
          {#if missing}<div class="banner warn">No board {board} in this Round · showing board {game.board}</div>{/if}
          {#if !ctx}
            {#if upcoming}<div class="banner">
                Upcoming · {snap.round?.name} · {startsIn(snap.round?.startsAt ?? null)}
              </div>{/if}
            {#if !store.connected}<div class="banner warn">Reconnecting to server…</div>{/if}
            {#if snap.stream === 'reconnecting'}<div class="banner warn">Lichess stream reconnecting…</div>{/if}
          {/if}
        </div>
      {/if}
    {/if}

    <div class="body">
      <div class="boardCol">
        {@render playerBar(orientation === 'black' ? 'white' : 'black')}
        {#if layout.chrome}
          <div class="evalStrip">
            <span class="pill" class:dim={bar.dim || view.inBranch}>{bar.score ? formatScore(bar.score) : '–'}</span>
            <span class="what">
              {#if panel?.main}
                <span class="line">
                  <span class="muted">Best</span> <b>{formatLine(panel.ply, panel.main.san.slice(0, 1))}</b>
                  {#if panel.main.san.length > 1}<span class="pv">
                      {formatLine(panel.ply + 1, panel.main.san.slice(1))}
                    </span>{/if}
                </span>
                <span class="stats">Main engine · {engineStats(panel.depth, panel.nodes, null)}</span>
              {:else}
                <span class="line muted">{status?.text ?? 'No engine output'}</span>
              {/if}
            </span>
          </div>
        {/if}
        <div class="hbar"><EvalBar score={bar.score} dim={bar.dim || view.inBranch} horizontal /></div>
        <div class="boardRow">
          <EvalBar score={bar.score} dim={bar.dim || view.inBranch} flip={orientation === 'black'} />
          <div class="board">
            <Board
              position={view.position}
              arrows={shapes}
              evals={arrowsMode === 'evals'}
              {orientation}
              onMove={(from, to) => (cursor = playOwn(view.cursor, from + to, view.latest))}
            />
          </div>
        </div>
        {@render playerBar(orientation === 'black' ? 'black' : 'white')}
      </div>

      {#if layout.panel}
        <aside class="p-{pane}">
          {#if layout.chrome}
            <div class="panes" role="tablist" aria-label="Panel">
              {#each panes as [id, label] (id)}
                <button type="button" role="tab" aria-selected={pane === id} onclick={() => (pane = id)}>
                  {label}
                </button>
              {/each}
            </div>
          {/if}

          <section class="card head">
            <div class="title">
              <h1>{ctx ? 'Archived' : upcoming ? 'Upcoming' : live ? 'Live' : 'Game over'}</h1>
              {#if ctx}<span class="result" class:word={game.result === '*'}>
                  {archivedResult(game)}
                </span>{:else if !upcoming && !live}<span class="result">
                  {formatResult(game.result)}
                </span>{/if}
            </div>
            {#if status && (!ctx || status.state === 'deep')}
              <span class="pill {status.state}"><i></i>{status.text}</span>
            {/if}
            {#if session.admin && layout.chrome && snap.round && deep}
              {#if deep === 'stop'}
                <button type="button" class="tool deepBtn" disabled={deepBusy} onclick={() => deepRequest(null)}>
                  Stop deep
                </button>
              {:else if deep === 'resume'}
                <button type="button" class="tool deepBtn" disabled={deepBusy} onclick={() => deepRequest('resume')}>
                  Resume deep
                </button>
                <button type="button" class="tool deepBtn" disabled={deepBusy} onclick={() => deepRequest('restart')}>
                  Restart deep
                </button>
              {:else}
                <button type="button" class="tool deepBtn" disabled={deepBusy} onclick={() => deepRequest('restart')}>
                  {deep === 'again' ? 'Deep again' : 'Deep analysis'}
                </button>
              {/if}
              {#if deepError}<span class="deepError" role="alert">{deepError}</span>{/if}
            {/if}
            {#if game.opening}<p class="opening" title={game.opening}>{game.opening}</p>{/if}
          </section>

          <div class="wideOnly"><EnginePanel info={panel} fen={view.position.fen} /></div>
          {#if layout.chrome}
            <div class="phoneOnly" data-pane="lines">
              <EnginePanel info={panel} fen={view.position.fen} linesOnly />
            </div>
          {/if}

          <section class="card graph" data-pane="graph" aria-label="Evaluation graph">
            <EvalGraph
              plies={game.plies}
              marks={analysis.marks}
              live={liveScore}
              cursor={view.live ? null : view.ply}
              onJump={(n) => (cursor = jump(view.cursor, n, view.latest))}
            />
          </section>

          <section class="card moves" data-pane="moves" aria-label="Moves">
            <header>
              <h2>Moves</h2>
              {#if layout.chrome}
                <span>
                  {analysis.scored === 0
                    ? 'Accuracy: no scored moves yet'
                    : `Accuracy: ${analysis.scored} of ${analysis.total} moves scored`}
                </span>
              {/if}
            </header>
            <MoveList
              plies={game.plies}
              marks={analysis.marks}
              cursor={view.ply}
              follow={view.live}
              onJump={(n) => (cursor = jump(view.cursor, n, view.latest))}
            />
            {#if layout.chrome}
              <footer>
                {@render stepButtons(false)}
                <span class="note" class:moved={view.behind > 0}>{note}</span>
                {#if !view.live}
                  <button type="button" class="live" onclick={() => (cursor = toLive(view.cursor))}>
                    {ctx ? 'End' : 'Back to live'}
                  </button>
                {/if}
                <span class="keys" aria-hidden="true"><kbd>←</kbd><kbd>→</kbd><kbd>Home</kbd><kbd>End</kbd></span>
              </footer>
            {/if}
          </section>
        </aside>
      {/if}
      {#if layout.chrome}
        <div class="phoneSteps">
          {@render stepButtons(true)}
          <button
            type="button"
            class="toLive"
            class:past={!!ctx}
            aria-pressed={view.live}
            title={note}
            onclick={() => (cursor = toLive(view.cursor))}
          >
            {#if ctx}End{:else}<i></i>LIVE{/if}
          </button>
        </div>
      {/if}
    </div>
  </main>
{/if}

<style>
  main {
    height: 100%;
  }
  .message {
    display: grid;
    place-items: center;
    padding: 16px;
    font-size: 24px;
    color: var(--muted);
    text-align: center;
  }

  /* Desktop (≥1100px): board beside the panel, one screen high. */
  .viewer {
    --panelMin: 400px;
    display: flex;
    flex-direction: column;
  }
  .tool {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: var(--radiusS);
    background: var(--surface2);
    color: var(--text);
    font: 500 13px var(--fontUi);
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
  }
  .tool:hover {
    border-color: var(--muted);
  }
  .banners {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 6px;
    padding: 8px 16px 0;
  }
  .banner {
    padding: 8px 12px;
    border-left: 3px solid var(--accent);
    border-radius: var(--radiusS);
    background: var(--accentBg);
    font-weight: 600;
  }
  .banner.warn {
    border-left-color: var(--warn);
    background: var(--warnBg);
  }
  .body {
    display: flex;
    flex: 1 1 0;
    gap: 16px;
    min-height: 0;
    padding: 12px 16px;
    container-type: size;
  }
  .boardCol {
    --boardW: min(calc(100cqh - 2 * var(--barH)), calc(100cqw - 34px - 16px - var(--panelMin)));
    display: flex;
    flex: none;
    flex-direction: column;
  }
  .nopanel .body {
    justify-content: center;
  }
  .nopanel .boardCol {
    --boardW: min(calc(100cqh - 2 * var(--barH)), calc(100cqw - 34px));
  }
  .boardCol > :global(.player) {
    padding-left: 34px;
  }
  .boardRow {
    display: flex;
    gap: 10px;
  }
  .board {
    width: var(--boardW);
  }
  .hbar,
  .evalStrip,
  .phoneSteps,
  .phoneOnly,
  .panes {
    display: none;
  }
  aside {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
  }
  .card {
    border-radius: var(--radius);
    background: var(--surface);
  }
  .head {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    padding: 14px 16px;
  }
  .title {
    display: flex;
    flex: 1 1 auto;
    align-items: baseline;
    gap: 10px;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .result {
    font: 600 20px var(--fontMono);
  }
  .result.word {
    color: var(--muted);
    font: 500 15px var(--fontUi);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--surface2);
    color: var(--text2);
    font-size: 12px;
    font-weight: 600;
  }
  .pill i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--muted);
  }
  .pill.searching {
    color: var(--accent);
  }
  .pill.searching i {
    background: var(--accent);
  }
  .pill.queued i {
    background: var(--warn);
  }
  .pill.none i,
  .pill.off i {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--muted);
  }
  .pill.off {
    color: var(--muted);
  }
  .pill.deep {
    color: var(--deep);
  }
  .pill.deep i {
    background: var(--deep);
  }
  .deepBtn {
    min-height: 26px;
    font-size: 12px;
  }
  .deepBtn:disabled {
    opacity: 0.6;
    cursor: wait;
  }
  .deepError {
    color: var(--warn);
    font-size: 12px;
  }
  .opening {
    flex-basis: 100%;
    margin: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .wideOnly {
    flex: none;
  }
  .graph {
    flex: none;
    padding: 10px 16px 12px;
  }
  /* At least 8 scoresheet rows (28 px each) under the header, above the footer; up to 10 as the panel allows. */
  .moves {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    min-height: 320px;
    max-height: 380px;
    overflow: hidden;
  }
  .moves header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 16px 6px;
  }
  h2 {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .moves header span {
    font-size: 12px;
    color: var(--muted);
  }
  footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    padding: 8px 12px;
    border-top: 1px solid var(--surface3);
  }
  .note {
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .note.moved {
    color: var(--warn);
  }
  .live {
    min-height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--radiusS);
    background: var(--accent);
    color: var(--onLight);
    font: 600 13px var(--fontUi);
    cursor: pointer;
  }
  .keys {
    display: inline-flex;
    gap: 4px;
    margin-left: auto;
  }
  .steps {
    display: flex;
    gap: 4px;
  }
  .step {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 28px;
    border: 1px solid var(--line);
    border-radius: var(--radiusS);
    background: var(--surface2);
    color: var(--text);
    cursor: pointer;
  }
  .step:hover {
    border-color: var(--muted);
  }
  .steps.big .step {
    width: 44px;
    height: 44px;
  }

  /* Stream layout (?chrome=0): no navigation, a little more room. */
  .stream .body {
    padding: 16px;
  }

  /* Tablet (700–1099px): board on top, cards below; the page scrolls. */
  @media (max-width: 1099px) {
    .viewer {
      overflow-y: auto;
    }
    .body {
      flex: none;
      flex-direction: column;
      align-items: center;
      container-type: inline-size;
    }
    .boardCol {
      --boardW: min(calc(100cqw - 34px), 720px);
    }
    .nopanel .boardCol {
      --boardW: min(calc(100cqw - 34px), calc(100dvh - 2 * var(--barH) - 160px));
    }
    aside {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      align-items: start;
      width: 100%;
      overflow: visible;
    }
    .head {
      grid-column: 1 / -1;
    }
    .moves {
      height: 360px;
    }
  }

  /* Phone (<700px): full-width board, a horizontal eval bar, one panel group at a time, big step buttons. */
  @media (max-width: 699px) {
    .banners {
      padding: 8px 12px 0;
    }
    .body {
      gap: 0;
      padding: 0 0 12px;
    }
    .boardCol {
      --boardW: 100cqw;
      width: 100%;
    }
    .boardCol > :global(.player) {
      padding: 0 12px;
    }
    .boardRow > :global(.bar) {
      display: none;
    }
    /* The main engine above the board: its eval in full, the best move and line, its depth and nodes. */
    .evalStrip {
      display: flex;
      align-items: center;
      gap: 10px;
      height: 44px;
      padding: 0 12px;
      border-top: 1px solid var(--line);
      background: var(--surface2);
    }
    .evalStrip .pill {
      flex: none;
      min-width: 62px;
      padding: 3px 8px;
      border-radius: var(--radiusS);
      background: var(--evalW);
      color: var(--onLight);
      font: 700 18px/1.2 var(--fontMono);
      text-align: center;
    }
    .evalStrip .pill.dim {
      opacity: 0.6;
    }
    .evalStrip .what {
      display: flex;
      flex: 1;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .evalStrip .line {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .evalStrip b {
      font-family: var(--fontMono);
    }
    .evalStrip .pv {
      color: var(--muted);
      font: 12px var(--fontMono);
    }
    .evalStrip .muted {
      color: var(--muted);
    }
    .evalStrip .stats {
      color: var(--dim);
      font-size: 11px;
    }
    .hbar {
      display: block;
    }
    .wideOnly {
      display: none;
    }
    .phoneOnly {
      display: block;
    }
    aside {
      display: grid;
      flex: none;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
      padding: 4px 8px 0;
      border-top: 0;
    }
    .head {
      order: 1; /* below the pane */
    }
    .panes {
      display: grid;
      grid-template-columns: 0.8fr 1.4fr 0.8fr;
      gap: 4px;
      padding: 3px;
      border: 1px solid var(--line);
      border-radius: var(--radius);
      background: var(--surface2);
    }
    .panes button {
      min-height: 30px;
      padding: 0 4px;
      overflow: hidden;
      border: 0;
      border-radius: var(--radiusS);
      background: none;
      color: var(--muted);
      font: 600 12px var(--fontUi);
      white-space: nowrap;
      text-overflow: ellipsis;
      cursor: pointer;
    }
    .panes button[aria-selected='true'] {
      background: var(--surface3);
      color: var(--text);
    }
    aside.p-moves > [data-pane]:not([data-pane='moves']),
    aside.p-lines > [data-pane]:not([data-pane='lines']),
    aside.p-graph > [data-pane]:not([data-pane='graph']) {
      display: none;
    }
    footer {
      display: none;
    }
    .moves {
      height: 220px;
    }
    .phoneSteps {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr)) 1.4fr;
      gap: 6px;
      order: 2;
      padding: 8px 8px 0;
    }
    .phoneSteps .steps {
      display: contents;
    }
    .phoneSteps .step {
      width: auto;
      height: 44px;
      background: var(--surface);
    }
    .toLive {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 0;
      border-radius: var(--radiusS);
      background: var(--liveBg);
      color: var(--liveText);
      font: 700 12px var(--fontUi);
      letter-spacing: 0.04em;
      cursor: pointer;
    }
    .toLive i {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--live);
    }
    .toLive.past {
      background: var(--surface3);
      color: var(--text);
    }
    .toLive[aria-pressed='true'] {
      opacity: 0.6;
    }
    .stream .phoneSteps {
      display: none;
    }
  }
</style>
