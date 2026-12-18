// Verdict and flags computed by code (D-19, P-1). The model never sets autor_leido,
// comunidad_leida or incompleto; they come from the server tool log and the loop state only.
// Order: normalize the model plan -> provenance filter -> flags from the log -> cap -> schema check.

import { capVerdict } from '../public/verdict-cap.mjs';
import { AVISO } from '../public/disclaimer.mjs';
import { assertPlan } from './schema.mjs';
import { createProvenance, filterPlan, canonicalUrl } from './provenance.mjs';
import { hostClass, hostFromUserInput, hostsData as defaultHosts, normalizeHost } from './tools/hosts.mjs';

export const SIN_EVIDENCIA = 'sin evidencia suficiente, no instales por este informe';
const SOFT_FAIL_CODES = new Set(['rate_limited', 'user_host_limit']);

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com', 'raw.githubusercontent.com']);

/** Source identity of a URL: owner/repo for GitHub hosts, the host itself for anything else. */
export function sourceKey(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = normalizeHost(u.hostname);
  const segs = u.pathname.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (GITHUB_HOSTS.has(host)) return segs.length >= 2 ? `gh:${segs[0]}/${segs[1]}` : null;
  if (host === 'api.github.com') return segs[0] === 'repos' && segs.length >= 3 ? `gh:${segs[1]}/${segs[2]}` : null;
  return `host:${host}`;
}

function entryUrl(e) {
  return e.finalUrl ?? e.url ?? '';
}

function entryAllowed(e, userHost, hostsData) {
  let host;
  try {
    host = normalizeHost(new URL(entryUrl(e)).hostname);
  } catch {
    return false;
  }
  return hostClass(host, hostsData) !== null || (userHost !== null && host === userHost);
}

/**
 * Flags from the server tool log only (AC61). A source counts when a fetch_page succeeded, its host
 * passes the same rule as the provenance filter, and it was not discarded.
 * @param {object} o
 * @param {{entries: object[], searchResolvedUrls?: Set<string>}} o.log
 * @param {string} o.userInput
 * @param {boolean} o.loopIncomplete        set by the loop when a budget, deadline or fallback applied
 * @param {Set<string>} [o.discarded]       canonical URLs dropped by the provenance filter
 */
export function computeFlags({ log, userInput, loopIncomplete, discarded = new Set(), hostsData = defaultHosts }) {
  const userHost = hostFromUserInput(userInput);
  const authorKeys = new Set();
  const typedKey = userHost && canonicalUrl(userInput) ? sourceKey(userInput.trim()) : null;
  if (typedKey) authorKeys.add(typedKey);
  for (const u of log.searchResolvedUrls ?? []) {
    const k = sourceKey(u);
    if (k) authorKeys.add(k);
  }

  const reads = log.entries.filter(
    (e) => e.tool === 'fetch_page' && e.ok === true && entryAllowed(e, userHost, hostsData) && !discarded.has(canonicalUrl(entryUrl(e)) ?? ''),
  );
  const autor_leido = reads.some((e) => {
    const k = sourceKey(entryUrl(e));
    return k !== null && authorKeys.has(k);
  });
  const comunidad_leida = reads.some((e) => hostClass(normalizeHost(new URL(entryUrl(e)).hostname), hostsData) === 'comunidad');
  const softFail = log.entries.some((e) => e.ok === false && SOFT_FAIL_CODES.has(e.code));
  return {
    autor_leido,
    comunidad_leida,
    incompleto: Boolean(loopIncomplete) || softFail,
    evidence: reads.length,
    readUrls: reads.map((e) => entryUrl(e)),
  };
}

// ---- model output normalization ---------------------------------------------------------

const clamp = (s, n) => [...String(s ?? '')].slice(0, n).join('');
const str = (v, n) => (typeof v === 'string' ? clamp(v.replace(/\u0000/g, ''), n) : '');
const strList = (v, maxItems, n) =>
  (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, maxItems).map((x) => clamp(x.trim(), n));

/**
 * Pull the JSON object out of the model text and coerce it to the shape of the schema.
 * Returns null when there is no usable object (parse error, treated as NO INSTALAR by the caller).
 * Unknown keys, including any `web` key the model wrote, are dropped.
 */
export function parseModelPlan(text) {
  if (typeof text !== 'string') return null;
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let raw;
  try {
    raw = JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    firmware: str(raw.firmware, 200),
    veredicto: typeof raw.veredicto === 'string' ? raw.veredicto : '',
    nota: str(raw.nota, 2000),
    instalador: str(raw.instalador, 1000),
    rescate: str(raw.rescate, 1000),
    antes: (Array.isArray(raw.antes) ? raw.antes : [])
      .filter((x) => x && typeof x === 'object' && typeof x.texto === 'string' && x.texto.trim())
      .slice(0, 30)
      .map((x) => ({ texto: clamp(x.texto.trim(), 500), url: typeof x.url === 'string' ? x.url.trim() : '' })),
    durante: strList(raw.durante, 30, 500),
    despues: strList(raw.despues, 30, 500),
    si_falla: strList(raw.si_falla, 30, 500),
    fuentes: (Array.isArray(raw.fuentes) ? raw.fuentes : [])
      .filter((x) => x && typeof x === 'object' && typeof x.url === 'string')
      .slice(0, 50)
      .map((x) => ({ titulo: str(x.titulo, 300) || 'Fuente', url: x.url.trim() })),
  };
}

// ---- results -----------------------------------------------------------------------------

function webBlock({ flags, discarded, fuentes, providerId, revisado }) {
  return {
    schema_version: 1,
    revisado,
    proveedor: clamp(providerId || 'unknown', 40),
    fuentes,
    fuentes_descartadas: discarded.slice(0, 100),
    aviso: AVISO,
    incompleto: flags.incompleto,
    autor_leido: flags.autor_leido,
    comunidad_leida: flags.comunidad_leida,
  };
}

/** Sources taken from what the server actually read, used when the model lists none. */
function sourcesFromReads(readUrls) {
  const out = [];
  for (const url of readUrls) {
    if (out.some((s) => s.url === url) || out.length >= 50) continue;
    out.push({ titulo: clamp(url.replace(/^https?:\/\//, ''), 300), url: clamp(url, 2048) });
  }
  return out;
}

/** Result built without the model: always NO INSTALAR with the fixed note (AC60, AC62). */
export function buildFallbackResult({ userInput, flags, providerId, revisado }) {
  const plan = {
    firmware: clamp(userInput.trim() || 'firmware sin nombre', 200),
    veredicto: 'NO INSTALAR',
    nota: SIN_EVIDENCIA,
    instalador: '',
    rescate: '',
    antes: [{ texto: 'Volvé a intentar la revisión más tarde o buscá la información en la página del autor.', url: '' }],
    durante: ['No flashees la unidad en base a este informe.'],
    despues: [],
    si_falla: [],
    web: webBlock({
      flags: { ...flags, incompleto: true },
      discarded: [],
      fuentes: sourcesFromReads(flags.readUrls ?? []),
      providerId,
      revisado,
    }),
  };
  assertPlan(plan);
  return plan;
}

/**
 * Close a review: model text in, schema-valid plan out. Never returns INSTALAR unless every flag
 * allows it (in v1 comunidad_leida is structurally false, AC63).
 * @param {object} o
 * @param {string|null} o.modelText       final model answer, or null when there was none
 * @param {{entries: object[], seenUrls: Set<string>, searchResolvedUrls: Set<string>}} o.log
 * @param {string} o.userInput
 * @param {boolean} o.loopIncomplete
 * @param {string} o.providerId
 * @param {string} o.revisado             ISO timestamp from the injected clock
 */
export function finalizeResult({ modelText, log, userInput, loopIncomplete, providerId, revisado, hostsData = defaultHosts }) {
  const base = computeFlags({ log, userInput, loopIncomplete, hostsData });
  const parsed = parseModelPlan(modelText);
  // No usable model answer, or nothing read at all: no evidence (AC62).
  if (!parsed || base.evidence === 0) return buildFallbackResult({ userInput, flags: base, providerId, revisado });

  const prov = createProvenance({ seenUrls: log.seenUrls, userInput, hostsData });
  const { plan: filtered, discarded } = filterPlan(parsed, prov);
  const discardedCanon = new Set(discarded.map((u) => canonicalUrl(u)).filter(Boolean));
  // Flags are taken after the filter (AC61): a discarded source does not count as read.
  const flags = computeFlags({ log, userInput, loopIncomplete, discarded: discardedCanon, hostsData });
  if (flags.evidence === 0) return buildFallbackResult({ userInput, flags, providerId, revisado });

  const capped = capVerdict({
    veredicto: filtered.veredicto,
    nota: clamp(filtered.nota, 2000),
    autor_leido: flags.autor_leido,
    comunidad_leida: flags.comunidad_leida,
    incompleto: flags.incompleto,
  });

  const fuentes = filtered.fuentes.length ? filtered.fuentes : sourcesFromReads(flags.readUrls);
  const plan = {
    firmware: filtered.firmware || clamp(userInput.trim(), 200) || 'firmware sin nombre',
    veredicto: capped.veredicto,
    nota: clamp(capped.nota, 2000),
    instalador: clamp(filtered.instalador, 1000),
    rescate: clamp(filtered.rescate, 1000),
    antes: filtered.antes.map((a) => ({ texto: clamp(a.texto, 500) || '-', url: a.url })),
    durante: filtered.durante.map((t) => clamp(t, 500)).filter(Boolean),
    despues: filtered.despues.map((t) => clamp(t, 500)).filter(Boolean),
    si_falla: filtered.si_falla.map((t) => clamp(t, 500)).filter(Boolean),
    web: webBlock({ flags, discarded, fuentes, providerId, revisado }),
  };
  try {
    assertPlan(plan);
  } catch {
    // Analysis error: the model output could not be made valid (AC62).
    return buildFallbackResult({ userInput, flags, providerId, revisado });
  }
  return plan;
}
