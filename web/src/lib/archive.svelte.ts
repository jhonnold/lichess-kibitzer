import { archiveSnapshot, withDeep, type ArchiveEvent } from '$shared/archive';
import type { Round, Snapshot } from '$shared/types';
import type { SnapSource } from './live.svelte';

/** One archived Round, fetched once per Round change (and again by refresh() while deep analysis writes it). `snap`
 *  adds what the live stream says of its deep analysis (`live`: the LiveStore's Snapshot). */
export class ArchiveStore implements SnapSource {
  readonly #live: () => Snapshot | null;
  #round = $state.raw<Snapshot | null>(null);
  snap = $derived.by(() => this.#round && withDeep(this.#round, this.#live()));
  readonly skew = 0;
  readonly connected = true; // "Loading…" while snap is null, never a reconnect banner
  error = $state<string | null>(null);
  #key = '';
  #failed = false; // plain field: reading it inside the route effect must not make the effect re-run

  constructor(live: () => Snapshot | null) {
    this.#live = live;
  }

  /** No-op for the loaded or loading ids (a failed load is retried: the Round may have been archived since); else snap = null, fetch, then the Snapshot or `error`. A reply for older ids is dropped. */
  load(tourId: string, roundId: string): void {
    const key = `${tourId}/${roundId}`;
    if (key === this.#key && !this.#failed) return;
    this.#key = key;
    this.#failed = false;
    this.#round = null;
    this.error = null;
    fetch(`/api/archive/${key}`)
      .then(async (res) => {
        if (res.status === 404) return 'This Round is not in the Archive';
        if (!res.ok) throw new Error(String(res.status));
        return archiveSnapshot((await res.json()) as Round);
      })
      .catch(() => 'Could not load the Round')
      .then((r) => {
        if (this.#key !== key) return;
        if (typeof r === 'string') {
          this.#failed = true;
          this.error = r;
        } else this.#round = r;
      });
  }

  /** Fetch the loaded Round again and swap it in, keeping the screen (no "Loading…": the Viewer keeps its Cursor). A
   *  failed fetch keeps the old one; a reply for older ids is dropped. No-op while nothing is loaded. */
  refresh(): void {
    const key = this.#key;
    if (!this.#round || this.#failed) return;
    fetch(`/api/archive/${key}`)
      .then(async (res) => (res.ok ? archiveSnapshot((await res.json()) as Round) : null))
      .catch(() => null)
      .then((r) => {
        if (r && this.#key === key) this.#round = r;
      });
  }
}

/** The archive index (every archived Round, by Event): the Events page and the Round picker. Fetched again whenever
 *  `key` changes (some Event's Current Round moved on, so a Round was archived). A failed fetch keeps the last list. */
export class IndexStore {
  events = $state.raw<ArchiveEvent[] | null>(null);
  #key: string | null = null;
  load(key: string): void {
    if (key === this.#key) return;
    this.#key = key;
    fetch('/api/archive')
      .then(async (res) => (res.ok ? ((await res.json()) as ArchiveEvent[]) : null))
      .catch(() => null)
      .then((e) => {
        if (e && this.#key === key) this.events = e;
      });
  }
  /** The archived Rounds of one Event. */
  of(tourId: string | null): ArchiveEvent | null {
    return this.events?.find((e) => e.tourId === tourId) ?? null;
  }
}
