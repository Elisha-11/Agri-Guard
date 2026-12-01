/**
 * Trying a send again after it failed (docs/offline-sync.md, "Queue").
 *
 * The browser's `online` event is not enough: a phone can believe it is online
 * and still not reach the server, and then no event ever comes. So failed sends
 * are repeated on a timer, and whenever the farmer comes back to the app.
 */

export const BACKOFF_MS = [30_000, 120_000, 600_000];

/**
 * @param {() => unknown} attempt runs the send again
 * @returns {{settle: (result: string) => void}} call `settle` with each send's result
 */
export function createRetry(attempt, backoff = BACKOFF_MS) {
  let timer = null;
  let failures = 0;

  return {
    settle(result) {
      clearTimeout(timer);
      timer = null;
      if (result !== "retry") {
        failures = 0;
        return;
      }
      timer = setTimeout(
        () => {
          // Only timed tries lengthen the wait: a farmer who keeps using the
          // app must not be pushed further back by each thing they do.
          failures += 1;
          Promise.resolve(attempt()).catch(() => {});
        },
        backoff[Math.min(failures, backoff.length - 1)],
      );
      timer.unref?.();
    },
  };
}

/** Run when signal returns and when the farmer comes back to the app. */
export function onReturn(run) {
  window.addEventListener("online", run);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run();
  });
}
