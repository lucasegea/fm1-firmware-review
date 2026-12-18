// Clock seam. Production uses the real one; tests inject a fake with the same three methods.
// The safe HTTP client only needs setTimeout and clearTimeout; the loop and limiter also use now().

export const realClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t),
});

/**
 * An AbortSignal that aborts when `parent` aborts or when `ms` elapse on `clock`.
 * `reason()` says which one fired first: 'parent', 'deadline' or null.
 * Always call dispose() to clear the timer and the listener.
 */
export function deadlineSignal(parent, ms, clock) {
  const ctrl = new AbortController();
  let why = null;
  const onParent = () => {
    if (!why) why = 'parent';
    ctrl.abort();
  };
  if (parent?.aborted) onParent();
  else parent?.addEventListener('abort', onParent, { once: true });
  const timer = clock.setTimeout(() => {
    if (!why) why = 'deadline';
    ctrl.abort();
  }, Math.max(0, ms));
  return {
    signal: ctrl.signal,
    reason: () => why,
    dispose() {
      clock.clearTimeout(timer);
      parent?.removeEventListener('abort', onParent);
    },
  };
}
