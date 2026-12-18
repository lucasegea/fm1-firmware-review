// Fake clock with the same surface as lib/clock.mjs. Timers only fire inside advance().
export function createFakeClock(start = 1_800_000_000_000) {
  let t = start;
  let id = 0;
  const timers = [];
  const clock = {
    timers,
    now: () => t,
    setTimeout(fn, ms) {
      const h = { id: ++id, at: t + ms, ms, fn, cleared: false, fired: false };
      timers.push(h);
      return h;
    },
    clearTimeout(h) {
      if (h) h.cleared = true;
    },
    /** Timers still pending (not cleared, not fired). */
    pending: () => timers.filter((x) => !x.cleared && !x.fired),
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = clock.pending().filter((x) => x.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        t = Math.max(t, due.at);
        due.fired = true;
        due.fn();
      }
      t = target;
    },
  };
  return clock;
}
