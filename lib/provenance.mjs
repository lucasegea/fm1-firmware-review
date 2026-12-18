// URL provenance (D-8, AC22, AC64, AC65). Model-written URLs are untrusted output.
// A URL survives only if (1) it appeared in a tool result of THIS review (or is the link the
// user typed) and (2) its host is on lib/hosts.json or is exactly the user's link host.
// Pure functions over data passed in: no state, nothing module-level.

import { hostFromUserInput, makeHostPolicy, hostsData as defaultHosts } from './tools/hosts.mjs';

export const REMOVED_LINK = '[enlace quitado]';
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]]+/gi;
const TRAILING = /[.,;:!?]+$/;

/** Canonical comparison form: absolute href, no fragment, no trailing punctuation. */
export function canonicalUrl(raw) {
  try {
    const u = new URL(String(raw).trim().replace(TRAILING, ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/**
 * @param {object} o
 * @param {Iterable<string>} o.seenUrls     every URL that appeared in a tool result (toolbox.log.seenUrls)
 * @param {string} [o.userInput]            the firmware/link text the user typed
 * @param {object} [o.hostsData]            override for tests
 */
export function createProvenance({ seenUrls, userInput = '', hostsData = defaultHosts }) {
  const seen = new Set();
  for (const u of seenUrls) {
    const c = canonicalUrl(u);
    if (c) seen.add(c);
  }
  const typed = canonicalUrl(userInput);
  if (typed) seen.add(typed);
  const hostPolicy = makeHostPolicy(hostFromUserInput(userInput), hostsData);

  function isAllowedUrl(raw) {
    const c = canonicalUrl(raw);
    if (!c || !seen.has(c)) return false;
    return hostPolicy(new URL(c).hostname);
  }

  /** Replace every http(s) URL in a text field that does not pass the rule. */
  function scrubText(text) {
    return String(text).replace(URL_IN_TEXT, (m) => (isAllowedUrl(m) ? m : REMOVED_LINK));
  }

  return { isAllowedUrl, scrubText };
}

/**
 * Filter a normalized model plan. Returns a new plan plus the URLs that were dropped.
 * fuentes[] entries with a bad URL are removed; antes[].url is blanked (the step text stays).
 * @returns {{plan: object, discarded: string[]}}
 */
export function filterPlan(plan, prov) {
  const discarded = [];
  const drop = (u) => {
    if (u && !discarded.includes(u) && discarded.length < 100) discarded.push(String(u).slice(0, 2048));
  };
  const scrubList = (list) => list.map((t) => prov.scrubText(t));

  const fuentes = [];
  for (const f of plan.fuentes ?? []) {
    if (prov.isAllowedUrl(f.url)) fuentes.push({ titulo: prov.scrubText(f.titulo), url: canonicalUrl(f.url) });
    else drop(f.url);
  }
  const antes = (plan.antes ?? []).map((a) => {
    if (!a.url || prov.isAllowedUrl(a.url)) return { texto: prov.scrubText(a.texto), url: a.url ? canonicalUrl(a.url) : '' };
    drop(a.url);
    return { texto: prov.scrubText(a.texto), url: '' };
  });

  return {
    discarded,
    plan: {
      ...plan,
      nota: prov.scrubText(plan.nota),
      instalador: prov.scrubText(plan.instalador),
      rescate: prov.scrubText(plan.rescate),
      antes,
      durante: scrubList(plan.durante),
      despues: scrubList(plan.despues),
      si_falla: scrubList(plan.si_falla),
      fuentes,
    },
  };
}
