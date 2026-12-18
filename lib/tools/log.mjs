// Server-side record of what the tools actually did. lib/verdict.mjs (lane E) computes
// autor_leido, comunidad_leida and incompleto from this log only, never from model text (D-19).
// The log lives in the request closure; nothing here is module-level state.

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;

export function createToolLog() {
  const entries = [];
  const seen = new Set();
  const searchResolved = new Set();

  function addSeen(text) {
    for (const m of String(text).matchAll(URL_RE)) seen.add(m[0].replace(/[.,;:!?]+$/, ''));
  }

  return {
    entries,
    /** Every URL that appeared in any tool result or was fetched in this review (AC22, AC64). */
    seenUrls: seen,
    /** Repo and issue URLs returned by the GitHub search backend (author-source resolution, D-19). */
    searchResolvedUrls: searchResolved,
    /**
     * @param {{tool: string, ok: boolean, code?: string, url?: string, finalUrl?: string, host?: string, hostClass?: string|null, urlsSeen?: string[], resolvedUrls?: string[]}} entry
     */
    record(entry) {
      entries.push({ seq: entries.length + 1, ...entry });
      if (entry.ok && entry.finalUrl) seen.add(entry.finalUrl);
      if (entry.ok && entry.url) seen.add(entry.url);
      for (const u of entry.urlsSeen ?? []) seen.add(u);
      for (const u of entry.resolvedUrls ?? []) searchResolved.add(u);
    },
    addSeen,
  };
}
