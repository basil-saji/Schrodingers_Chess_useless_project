const enabled = typeof location !== 'undefined' && new URLSearchParams(location.search).get('trace-match') === '1';

/** Opt in with ?trace-match=1. Marks carry numeric timings and versions only. */
export function traceMatch(stage: string, detail: Record<string, unknown> = {}) {
  if (enabled) {
    performance.mark('match:' + stage, { detail });
  }
}
