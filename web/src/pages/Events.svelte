<script lang="ts">
  import { onMount } from 'svelte';
  import type { IndexStore } from '$lib/archive.svelte';
  import type { LiveStore } from '$lib/live.svelte';
  import { gamesText, homeGroups, type EventCard } from '$shared/events';
  import { countdown } from '$shared/viewer';

  // The home page: every followed Event (its Current Round and first Tracked games), then the archived Events no longer
  // followed. Needs only the site-wide list and the archive index, not the stream's Event.
  const { store, index, query }: { store: LiveStore; index: IndexStore; query: string } = $props();
  const groups = $derived(homeGroups(store.events, index.events));
  let now = $state(Date.now());
  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(tick);
  });
  // 'starting' is the countdown's own text for a start time that has passed
  const startsIn = (startsAt: number | null) => {
    const left = countdown(startsAt, now - store.skew);
    return left === null ? 'Upcoming' : left === 'starting' ? left : `starts in ${left}`;
  };
  const when = (at: number | null) =>
    at === null ? '' : ` · ${new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
  /** No Current Round: what the card says instead of the Round's name. */
  const noRound = (c: EventCard) =>
    c.next
      ? `Next: ${c.next.name}${when(c.next.startsAt)}`
      : c.state === 'finished'
        ? 'Finished'
        : c.polled
          ? 'No Rounds yet'
          : 'Waiting for the first Round';
</script>

{#if !store.snap}
  <main class="message">{store.connected ? 'Loading…' : 'Connecting…'}</main>
{:else}
  <main>
    <div class="wrap">
      <h1>Events</h1>

      <section aria-labelledby="h-following">
        <h2 id="h-following">FOLLOWING · {groups.following.length}</h2>
        {#if groups.following.length === 0}
          <p class="note">No Event is followed. An Admin adds one on the Admin page.</p>
        {:else}
          <div class="cards">
            {#each groups.following as c (c.tourId)}
              <article>
                {#snippet head()}
                  <span class="line">
                    {#if c.state === 'live'}<span class="live"><i></i>LIVE</span>{/if}
                    {#if c.round}
                      <span class="round">{c.round}</span>
                      <span class="dot">·</span>
                      <span>{gamesText(c.games)}</span>
                      {#if c.state === 'upcoming'}<span class="dot">·</span><span>{startsIn(c.startsAt)}</span>{/if}
                      {#if c.state === 'over'}<span class="dot">·</span><span>finished</span>{/if}
                    {:else}
                      <span class="round">{noRound(c)}</span>
                    {/if}
                    {#if c.primary}<span class="primary" title="The Event that #/board/n links follow">
                        Primary
                      </span>{/if}
                  </span>
                  <span class="name">{c.name}</span>
                {/snippet}
                {#if c.overview}
                  <a class="top" href={c.overview + query}>{@render head()}</a>
                {:else}
                  <div class="top">{@render head()}</div>
                {/if}
                {#if c.top.length}
                  <ul>
                    {#each c.top as b (b.board)}
                      <li>
                        <a href={b.href + query}>
                          <span class="players">{b.players}</span>
                          <span class="eval">{b.eval}</span>
                          <span class="move">{b.move}</span>
                        </a>
                      </li>
                    {/each}
                  </ul>
                {/if}
                <footer>
                  {#if c.round}<a href={c.overview + query}>Overview</a>{/if}
                  {#if c.pastHref}<a href={c.pastHref + query}>Past rounds ({c.past})</a>{/if}
                </footer>
              </article>
            {/each}
          </div>
        {/if}
      </section>

      {#if groups.past.length}
        <section aria-labelledby="h-past">
          <div class="h2row">
            <h2 id="h-past">PAST EVENTS · {groups.past.length}</h2>
            <span>Events no longer followed. Every Round stays here, with its analysis.</span>
          </div>
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th class="n">Rounds</th>
                <th class="dates">Dates</th>
                <th class="open"><span class="sr">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {#each groups.past as p (p.tourId)}
                <tr>
                  <td class="ev">{p.name}</td>
                  <td class="n">{p.rounds}</td>
                  <td class="dates">{p.dates}</td>
                  <td class="open"><a href={p.href + query}>Browse rounds →</a></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </section>
      {/if}
    </div>
  </main>
{/if}

<style>
  main {
    height: 100%;
    overflow-y: auto;
  }
  .wrap {
    display: flex;
    flex-direction: column;
    gap: 32px;
    max-width: 1200px;
    margin: 0 auto;
    padding: 28px 24px 40px;
  }
  .message {
    display: grid;
    place-items: center;
    color: var(--muted);
    font-size: 24px;
    text-align: center;
  }
  h1 {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  h2 {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }
  .h2row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
  }
  .h2row span,
  .note {
    margin: 0;
    color: var(--dim);
    font-size: 13px;
  }
  a {
    color: inherit;
    text-decoration: none;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
  article {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface2);
  }
  .top {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 16px 16px 12px;
  }
  a.top:hover .name {
    color: var(--accent);
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    color: var(--muted);
  }
  .round {
    color: var(--text2);
  }
  .dot {
    color: var(--dim);
  }
  .name {
    font-size: 18px;
    font-weight: 700;
    line-height: 1.3;
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--liveBg);
    color: var(--liveText);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .live i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--live);
  }
  .primary {
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--surface3);
    color: var(--text2);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  ul {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0 8px 8px;
    list-style: none;
  }
  li a {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 64px 56px;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
    padding: 6px 8px;
    border-radius: var(--radiusS);
    background: var(--bg);
  }
  li a:hover {
    background: var(--surface3);
  }
  .players {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .eval {
    justify-self: end;
    color: var(--text2);
    font: 600 13px var(--fontMono);
  }
  .move {
    justify-self: end;
    color: var(--muted);
    font-size: 12px;
  }
  footer {
    display: flex;
    gap: 16px;
    margin-top: auto;
    padding: 10px 16px;
    border-top: 1px solid var(--line);
    font-size: 13px;
  }
  footer:empty {
    display: none;
  }
  footer a,
  .open a {
    color: var(--accent);
    font-weight: 600;
  }
  table {
    width: 100%;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    border-collapse: separate;
    border-spacing: 0;
    background: var(--surface2);
  }
  th {
    padding: 10px 16px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
    text-align: left;
  }
  td {
    padding: 12px 16px;
    border-top: 1px solid var(--line);
  }
  .ev {
    font-weight: 600;
  }
  td.n {
    color: var(--text2);
  }
  td.dates {
    color: var(--muted);
  }
  .n {
    width: 120px;
  }
  .dates {
    width: 200px;
  }
  .open {
    width: 160px;
    text-align: right;
    white-space: nowrap;
  }
  .sr {
    position: absolute;
    left: -9999px;
  }
  @media (max-width: 1099px) {
    .cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 699px) {
    .wrap {
      gap: 24px;
      padding: 16px 12px 24px;
    }
    h1 {
      font-size: 22px;
    }
    .cards {
      gap: 8px;
    }
    .dates,
    .n {
      display: none;
    }
    .open {
      width: auto;
    }
  }
</style>
