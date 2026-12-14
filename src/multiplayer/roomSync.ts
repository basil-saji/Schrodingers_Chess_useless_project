type Options = {
  version: () => number;
  refresh: () => Promise<boolean>;
  random?: () => number;
};

/** One fetch at a time, with bounded retries when push delivery is unavailable. */
export function createRoomSync({ version, refresh, random = Math.random }: Options) {
  let healthy = false;
  let stopped = false;
  let paused = false;
  let inFlight = false;
  let pending = false;
  let target = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 2000;
  let lastStart = -Infinity;
  let advisoryDelay = 1500;
  let advisoryAfter = -Infinity;

  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay: number) => {
    if (stopped || paused || inFlight || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, Math.max(delay, lastStart + 1500 - Date.now()));
  };
  const fallback = () => {
    schedule(Math.round(backoff * (0.8 + random() * 0.4)));
    backoff = Math.min(backoff * 2, 30000);
  };
  const run = async () => {
    if (stopped || paused) return;
    inFlight = true;
    pending = false;
    const requested = target;
    const before = version();
    lastStart = Date.now();
    let ok = false;
    try { ok = await refresh(); } finally {
      inFlight = false;
      if (version() > before) {
        advisoryDelay = 1500;
        advisoryAfter = -Infinity;
      } else if (requested > before && ok) {
        advisoryDelay = Math.min(advisoryDelay * 2, 30000);
        advisoryAfter = Date.now() + advisoryDelay;
      }
      if (target <= version() || target === requested) target = -1;
      if (pending) schedule(0);
      else if (target > version()) schedule(advisoryAfter - Date.now());
      else if (!healthy || !ok) {
        // When the HTTP path alone fails, retry to recover that failed fetch.
        fallback();
      } else backoff = 2000;
    }
  };
  const recover = () => {
    pending = true;
    clear();
    schedule(0);
  };

  return {
    notify(next: unknown) {
      if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= version() || next <= target) return;
      target = next;
      clear();
      schedule(advisoryAfter - Date.now());
    },
    connected() { healthy = true; backoff = 2000; recover(); },
    disconnected() { healthy = false; clear(); fallback(); },
    recover,
    pause() { paused = true; clear(); },
    resume() { paused = false; recover(); },
    stop() { stopped = true; clear(); },
  };
}
