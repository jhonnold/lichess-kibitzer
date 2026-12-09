/** Viewer preferences kept in localStorage, shared by the Event header's buttons and the Viewer's `f` / `a` keys. */
const read = (key: string, fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
};
const write = (key: string, on: boolean) => {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // storage unavailable: the choice lasts until reload
  }
};

const FLIP_KEY = 'kibitzer.flip';
const ARROWS_KEY = 'kibitzer.arrows';

class Prefs {
  flipped = $state(read(FLIP_KEY, false));
  arrows = $state(read(ARROWS_KEY, true));
  flip(): void {
    this.flipped = !this.flipped;
    write(FLIP_KEY, this.flipped);
  }
  toggleArrows(): void {
    this.arrows = !this.arrows;
    write(ARROWS_KEY, this.arrows);
  }
}
export const prefs = new Prefs();
