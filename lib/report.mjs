// Builders for the downloadable JSON and markdown. The markdown is assembled only from
// fields that already passed the schema; model-written markdown is never passed through.

import { assertPlan, SchemaError } from './schema.mjs';
import { AVISO } from '../public/disclaimer.mjs';

export { AVISO };

export class ReportError extends Error {
  constructor(code) {
    super(`report error: ${code}`);
    this.name = 'ReportError';
    this.code = code;
  }
}

const DESKTOP_KEYS = ['firmware', 'veredicto', 'nota', 'instalador', 'rescate', 'antes', 'durante', 'despues', 'si_falla'];
const WEB_KEYS = ['schema_version', 'revisado', 'proveedor', 'fuentes', 'fuentes_descartadas', 'aviso', 'incompleto', 'autor_leido', 'comunidad_leida'];

/** Pick the exact keys, in a fixed order, from a validated or candidate result. */
function pick(src, keys) {
  const out = {};
  for (const k of keys) out[k] = src[k];
  return out;
}

/** Throws ReportError('missing_aviso') or SchemaError. Returns a plain object with only the known keys. */
export function buildJson(result) {
  if (result == null || typeof result !== 'object' || result.web == null || typeof result.web.aviso !== 'string') {
    throw new ReportError('missing_aviso');
  }
  const plan = { ...pick(result, DESKTOP_KEYS), web: pick(result.web, WEB_KEYS) };
  assertPlan(plan);
  return plan;
}

export function buildJsonText(result) {
  return JSON.stringify(buildJson(result), null, 2) + '\n';
}

/** One-line field: no line breaks, no leading heading marker. */
export function oneLine(text) {
  return String(text)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/^#+/, '');
}

/** Text used inside [label](url): also drop brackets so the link cannot be rewritten. */
function linkLabel(text) {
  return oneLine(text).replace(/[\[\]]/g, '');
}

const bullets = (items) => items.map((t) => `- ${oneLine(t)}`);

export function buildMarkdown(result) {
  const p = buildJson(result);
  const lines = [];
  lines.push(`## Veredicto: ${p.veredicto}`, '');
  lines.push(`**Firmware:** ${oneLine(p.firmware)}`, '');
  if (p.nota) lines.push(oneLine(p.nota), '');
  lines.push(`> ${AVISO}`, '');
  if (p.web.incompleto) lines.push('_Revisión incompleta: no se llegó a leer todo lo necesario._', '');
  if (p.instalador) lines.push('## Instalador', '', oneLine(p.instalador), '');
  if (p.rescate) lines.push('## Rescate', '', oneLine(p.rescate), '');

  lines.push('## Antes', '');
  lines.push(...p.antes.map((a) => (a.url ? `- [${linkLabel(a.texto)}](${a.url})` : `- ${oneLine(a.texto)}`)), '');
  lines.push('## Durante', '', ...bullets(p.durante), '');
  lines.push('## Después', '', ...bullets(p.despues), '');
  lines.push('## Si falla', '', ...bullets(p.si_falla), '');

  lines.push('## Fuentes', '');
  lines.push(...(p.web.fuentes.length ? p.web.fuentes.map((f) => `- [${linkLabel(f.titulo)}](${f.url})`) : ['- (ninguna)']), '');
  lines.push(`_Revisado: ${p.web.revisado} con ${oneLine(p.web.proveedor)}._`, '');
  return lines.join('\n');
}

export { SchemaError };
