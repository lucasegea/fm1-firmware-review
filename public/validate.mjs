// Client-side validator for imported result files (D-5, AC32).
// Mirrors schema/plan.schema.json (same keys, types and limits) with one deliberate
// difference: web.aviso only has to be a string. The page never shows the file's aviso
// (it renders the fixed constant, AC77), so a different aviso is ignored, not rejected.
// Browser-servable: no node imports. Errors carry paths and codes, never the offending values.
// test/e2e/validate-parity.spec.mjs keeps this in step with the schema.

import { VEREDICTOS } from './verdict-cap.mjs';

const DESKTOP_KEYS = ['firmware', 'veredicto', 'nota', 'instalador', 'rescate', 'antes', 'durante', 'despues', 'si_falla'];
const WEB_KEYS = ['schema_version', 'revisado', 'proveedor', 'fuentes', 'fuentes_descartadas', 'aviso', 'incompleto', 'autor_leido', 'comunidad_leida'];
const LINE_LISTS = ['durante', 'despues', 'si_falla'];
const REVISADO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const HTTP_URL = /^https?:\/\/[^\s]+$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;

function exactKeys(obj, keys, path, errors) {
  for (const k of keys) if (!(k in obj)) errors.push(`${path}${k}: missing`);
  for (const k of Object.keys(obj)) if (!keys.includes(k)) errors.push(`${path}${k}: unknown`);
}

/** @returns {{ok:true, plan:object} | {ok:false, errors:string[]}} */
export function validatePlan(plan) {
  const errors = [];
  if (!isObj(plan)) return { ok: false, errors: ['(root): not an object'] };
  exactKeys(plan, [...DESKTOP_KEYS, 'web'], '', errors);

  if (!isStr(plan.firmware, 1, 200)) errors.push('firmware: invalid');
  if (!VEREDICTOS.includes(plan.veredicto)) errors.push('veredicto: invalid');
  if (!isStr(plan.nota, 0, 2000)) errors.push('nota: invalid');
  if (!isStr(plan.instalador, 0, 1000)) errors.push('instalador: invalid');
  if (!isStr(plan.rescate, 0, 1000)) errors.push('rescate: invalid');

  if (!Array.isArray(plan.antes) || plan.antes.length > 30) errors.push('antes: invalid');
  else {
    plan.antes.forEach((a, i) => {
      if (!isObj(a)) return errors.push(`antes[${i}]: invalid`);
      exactKeys(a, ['texto', 'url'], `antes[${i}].`, errors);
      if (!isStr(a.texto, 1, 500)) errors.push(`antes[${i}].texto: invalid`);
      if (!(isStr(a.url, 0, 2048) && (a.url === '' || HTTP_URL.test(a.url)))) errors.push(`antes[${i}].url: invalid`);
    });
  }
  for (const k of LINE_LISTS) {
    if (!Array.isArray(plan[k]) || plan[k].length > 30 || !plan[k].every((t) => isStr(t, 1, 500))) errors.push(`${k}: invalid`);
  }

  const web = plan.web;
  if (!isObj(web)) errors.push('web: invalid');
  else {
    exactKeys(web, WEB_KEYS, 'web.', errors);
    if (web.schema_version !== 1) errors.push('web.schema_version: invalid');
    if (!(typeof web.revisado === 'string' && REVISADO.test(web.revisado))) errors.push('web.revisado: invalid');
    if (!isStr(web.proveedor, 1, 40)) errors.push('web.proveedor: invalid');
    if (!Array.isArray(web.fuentes) || web.fuentes.length > 50) errors.push('web.fuentes: invalid');
    else {
      web.fuentes.forEach((f, i) => {
        if (!isObj(f)) return errors.push(`web.fuentes[${i}]: invalid`);
        exactKeys(f, ['titulo', 'url'], `web.fuentes[${i}].`, errors);
        if (!isStr(f.titulo, 1, 300)) errors.push(`web.fuentes[${i}].titulo: invalid`);
        if (!(isStr(f.url, 1, 2048) && HTTP_URL.test(f.url))) errors.push(`web.fuentes[${i}].url: invalid`);
      });
    }
    if (!Array.isArray(web.fuentes_descartadas) || web.fuentes_descartadas.length > 100 || !web.fuentes_descartadas.every((u) => isStr(u, 0, 2048))) {
      errors.push('web.fuentes_descartadas: invalid');
    }
    if (typeof web.aviso !== 'string') errors.push('web.aviso: invalid');
    for (const k of ['incompleto', 'autor_leido', 'comunidad_leida']) {
      if (typeof web[k] !== 'boolean') errors.push(`web.${k}: invalid`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, plan };
}
