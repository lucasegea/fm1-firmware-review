// Safe renderer (AC35, AC78, AC79). Everything the model or an imported file wrote goes in as
// text nodes. No innerHTML, no markdown parsing, no images. The only anchors are built by
// safeLink() from structured url fields, and only for http and https.

import { AVISO, AVISO_IMPORTADO } from './disclaimer.mjs';

/** Element with optional class and text content (text only, never HTML). */
export function el(tag, { className, text, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

/** Returns a normalized href when url is a plain http or https URL, else null. */
export function safeHref(url) {
  if (typeof url !== 'string') return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u.href;
}

/** An anchor for http(s) urls, otherwise an inert span with the same text. */
export function safeLink(label, url) {
  const href = safeHref(url);
  if (!href) return el('span', { className: 'inert-link', text: label });
  return el('a', { text: label, attrs: { href, rel: 'noopener noreferrer', target: '_blank' } });
}

const section = (title, content) => el('section', { className: 'block' }, [el('h3', { text: title }), content]);
const list = (items) => el('ul', {}, items.map((t) => el('li', { text: t })));

function antesList(antes) {
  return el(
    'ul',
    {},
    antes.map((a) => el('li', {}, a.url ? [safeLink(a.texto, a.url)] : [document.createTextNode(a.texto)])),
  );
}

function fuentesList(fuentes) {
  if (!fuentes.length) return el('p', { className: 'muted', text: 'Ninguna fuente quedó verificada.' });
  return el('ul', { className: 'sources' }, fuentes.map((f) => el('li', {}, [safeLink(f.titulo, f.url)])));
}

/**
 * Fills `root` with the result view. `plan` must already be validated.
 * `imported` adds the not-verified banner. The aviso always comes from the code constant.
 */
export function renderResult(root, plan, { imported = false } = {}) {
  root.replaceChildren();
  const web = plan.web;

  const card = el('section', { className: 'verdict-card', attrs: { 'data-verdict': plan.veredicto, id: 'verdict-card' } });
  card.append(
    el('p', { className: 'verdict-label', text: 'Veredicto' }),
    el('p', { className: 'verdict', attrs: { id: 'verdict-text' }, text: plan.veredicto }),
    el('p', { className: 'firmware', text: plan.firmware }),
  );
  if (imported) card.append(el('p', { className: 'banner banner-imported', attrs: { id: 'imported-banner', role: 'status' }, text: AVISO_IMPORTADO }));
  if (plan.nota) card.append(el('p', { className: 'nota', text: plan.nota }));
  if (web.incompleto) card.append(el('p', { className: 'banner banner-warn', text: 'Revisión incompleta: no se llegó a leer todo lo necesario.' }));
  card.append(el('p', { className: 'aviso', attrs: { id: 'aviso' }, text: AVISO }));
  card.append(el('h3', { text: 'Fuentes' }), fuentesList(web.fuentes));
  root.append(card);

  const details = el('div', { className: 'details' });
  if (plan.instalador) details.append(section('Instalador', el('p', { text: plan.instalador })));
  if (plan.rescate) details.append(section('Rescate', el('p', { text: plan.rescate })));
  if (plan.antes.length) details.append(section('Antes', antesList(plan.antes)));
  if (plan.durante.length) details.append(section('Durante', list(plan.durante)));
  if (plan.despues.length) details.append(section('Después', list(plan.despues)));
  if (plan.si_falla.length) details.append(section('Si falla', list(plan.si_falla)));
  if (web.fuentes_descartadas.length) {
    details.append(el('p', { className: 'muted', text: `Se descartaron ${web.fuentes_descartadas.length} enlaces que no se pudieron comprobar.` }));
  }
  details.append(el('p', { className: 'muted', text: `Revisado: ${web.revisado} con ${web.proveedor}.` }));
  root.append(details);
}
