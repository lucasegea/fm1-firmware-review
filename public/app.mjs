// Page controller: form, live progress (NDJSON), result view, downloads, import, remember key.
// No inline script, no third-party code, no analytics. Model text only reaches the DOM through render.mjs.

import { capVerdict } from './verdict-cap.mjs';
import { validatePlan } from './validate.mjs';
import { renderResult, el } from './render.mjs';

const KEY_STORAGE = 'fm1-provider-key';
const IMPORT_MAX_BYTES = 200 * 1024;

const $ = (id) => document.getElementById(id);
const app = $('app');
const form = $('review-form');
const keyInput = $('key');
const rememberBox = $('remember');
const rememberNote = $('remember-note');
const errorBox = $('error-box');
const importError = $('import-error');
const progressList = $('progress-list');

let controller = null;
let current = null; // { markdown, json } of the live result, null for imported ones

// ---- state ------------------------------------------------------------------------------

function setState(state) {
  app.dataset.state = state;
  $('form-view').hidden = state === 'loading' || state === 'result';
  $('loading-view').hidden = state !== 'loading';
  $('import-view').hidden = state === 'loading';
  $('result-view').hidden = state !== 'result';
}

function showError(box, message) {
  box.replaceChildren(document.createTextNode(message));
  box.hidden = false;
}

function clearErrors() {
  errorBox.hidden = true;
  importError.hidden = true;
}

// ---- remember / forget the key ----------------------------------------------------------

function storageGet() {
  try { return localStorage.getItem(KEY_STORAGE); } catch { return null; }
}
function storageSet(value) {
  try {
    if (value === null) localStorage.removeItem(KEY_STORAGE);
    else localStorage.setItem(KEY_STORAGE, value);
  } catch { /* storage blocked: the key simply is not remembered */ }
}

function syncRemember() {
  rememberNote.hidden = !rememberBox.checked;
  const value = keyInput.value.trim();
  storageSet(rememberBox.checked && value ? value : null);
}

function restoreKey() {
  const saved = storageGet();
  if (saved) {
    keyInput.value = saved;
    rememberBox.checked = true;
  }
  rememberNote.hidden = !rememberBox.checked;
}

rememberBox.addEventListener('change', syncRemember);
keyInput.addEventListener('input', () => { if (rememberBox.checked) syncRemember(); });
$('forget').addEventListener('click', () => {
  storageSet(null);
  keyInput.value = '';
  rememberBox.checked = false;
  rememberNote.hidden = true;
});

// ---- messages ---------------------------------------------------------------------------

const ERRORS = {
  missing_key: 'Falta la clave de API.',
  invalid_key_format: 'Esa clave no tiene forma de clave de API. Hace falta una clave de API de la consola del proveedor, sin espacios; las fichas de suscripción no sirven.',
  key_in_url: 'La clave nunca va en la dirección. Recargá la página e intentá de nuevo.',
  missing_field: 'Falta escribir el firmware o el enlace.',
  field_too_long: 'Alguno de los campos es demasiado largo (máximo 200 caracteres).',
  invalid_field: 'Alguno de los campos tiene caracteres que no se aceptan.',
  body_too_large: 'Los datos enviados son demasiado grandes.',
  provider_not_available: 'Ese proveedor todavía no está disponible. Por ahora solo DeepSeek.',
  rate_limited: 'Llegaste al límite de revisiones por hora. Probá de nuevo más tarde.',
  busy: 'El servicio está ocupado con otras revisiones. Probá de nuevo en unos segundos.',
  review_disabled: 'El servicio está en pausa por ahora. Probá más tarde.',
  provider_auth: 'El proveedor rechazó la clave. Revisá que esté bien copiada y que siga activa.',
  provider_billing: 'El proveedor dice que tu cuenta no tiene saldo o crédito.',
  provider_rate_limit: 'El proveedor te pidió esperar (límite de uso de tu cuenta). Probá de nuevo en un rato.',
  internal_error: 'Algo falló del lado del servicio. Probá de nuevo.',
  network: 'No se pudo conectar con el servicio. Revisá tu conexión.',
  cut: 'La conexión se cortó antes de terminar la revisión.',
};

function errorMessage(code) {
  return ERRORS[code] ?? `No se pudo completar la revisión (código: ${String(code).slice(0, 40)}).`;
}

const STAGES = {
  start: 'Arrancando la revisión…',
  thinking: 'Pensando qué buscar…',
  searching: 'Buscando fuentes…',
  reading: 'Leyendo una fuente',
  concluding: 'Armando la conclusión…',
  verifying: 'Verificando las fuentes citadas…',
};

function progressText(ev) {
  const base = STAGES[ev.stage] ?? 'Trabajando…';
  if (ev.stage === 'reading' && typeof ev.host === 'string') return `Leyendo ${ev.host.slice(0, 80)}…`;
  return base;
}

// ---- review -----------------------------------------------------------------------------

function buildBody() {
  const unit = {};
  for (const [field, id] of [['firmware', 'unit-firmware'], ['flash', 'unit-flash'], ['model', 'unit-model']]) {
    const v = $(id).value.trim();
    if (v) unit[field] = v;
  }
  const body = { provider: $('provider').value, firmware: $('firmware').value.trim() };
  if (Object.keys(unit).length) body.unit = unit;
  return body;
}

/** Yields parsed NDJSON events from a fetch response body. */
async function* readEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line);
    }
    if (done) break;
  }
  if (buffer.trim()) yield JSON.parse(buffer);
}

function addProgress(text) {
  progressList.append(el('li', { text }));
}

async function runReview() {
  clearErrors();
  const apiKey = keyInput.value.trim();
  controller = new AbortController();
  progressList.replaceChildren();
  addProgress('Enviando la consulta…');
  setState('loading');

  let outcome = null; // 'result' | error code
  try {
    const response = await fetch('/api/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-provider-key': apiKey },
      body: JSON.stringify(buildBody()),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!(response.headers.get('content-type') ?? '').includes('ndjson')) {
      let code = 'internal_error';
      try { code = (await response.json()).code ?? code; } catch { /* keep the generic code */ }
      outcome = code;
    } else {
      for await (const ev of readEvents(response)) {
        if (ev.type === 'progress') addProgress(progressText(ev));
        else if (ev.type === 'result') {
          const checked = validatePlan(ev.result);
          if (!checked.ok || typeof ev.markdown !== 'string' || typeof ev.json !== 'string') { outcome = 'internal_error'; break; }
          current = { markdown: ev.markdown, json: ev.json };
          showResult(checked.plan, { imported: false });
          outcome = 'result';
        } else if (ev.type === 'error') {
          outcome = String(ev.code);
        }
      }
      outcome ??= 'cut';
    }
  } catch (err) {
    outcome = err?.name === 'AbortError' ? 'aborted' : 'network';
  }
  controller = null;
  if (outcome === 'result') return;
  setState('form');
  if (outcome !== 'aborted') showError(errorBox, errorMessage(outcome));
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (controller) return;
  if (!form.reportValidity()) return;
  syncRemember();
  runReview();
});

$('cancel').addEventListener('click', () => controller?.abort());

// ---- result view ------------------------------------------------------------------------

function showResult(plan, { imported }) {
  renderResult($('result-root'), plan, { imported });
  $('downloads').hidden = imported;
  $('raw-views').hidden = imported;
  $('raw-md').textContent = imported ? '' : current.markdown;
  $('raw-json').textContent = imported ? '' : current.json;
  setState('result');
  $('verdict-card').scrollIntoView?.({ block: 'start' });
}

function utcStamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

/** File names never contain visitor input: fixed prefix, UTC stamp, fixed extension (AC75). */
function download(text, extension, mime) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = el('a', { attrs: { href: url, download: `fm1-review-${utcStamp()}.${extension}`, rel: 'noopener noreferrer' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

$('download-md').addEventListener('click', () => current && download(current.markdown, 'md', 'text/markdown'));
$('download-json').addEventListener('click', () => current && download(current.json, 'json', 'application/json'));
$('again').addEventListener('click', () => {
  current = null;
  clearErrors();
  setState('form');
  $('firmware').focus();
});

// ---- import -----------------------------------------------------------------------------

$('import-file').addEventListener('change', async (event) => {
  const input = event.target;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  importError.hidden = true;
  if (file.size > IMPORT_MAX_BYTES) return showError(importError, 'El archivo es demasiado grande para ser un resultado.');
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return showError(importError, 'El archivo no es un JSON válido.');
  }
  const checked = validatePlan(data);
  if (!checked.ok) {
    const where = checked.errors.slice(0, 3).map((e) => e.split(':')[0]).join(', ');
    return showError(importError, `El archivo no es un resultado válido de este servicio (revisá: ${where}).`);
  }
  // The verdict of a file is never trusted: recompute it with the shared cap (AC76).
  const plan = structuredClone(checked.plan);
  const capped = capVerdict({
    veredicto: plan.veredicto,
    nota: plan.nota,
    autor_leido: plan.web.autor_leido,
    comunidad_leida: plan.web.comunidad_leida,
    incompleto: plan.web.incompleto,
  });
  plan.veredicto = capped.veredicto;
  plan.nota = capped.nota;
  current = null;
  clearErrors();
  showResult(plan, { imported: true });
});

// ---- start ------------------------------------------------------------------------------

restoreKey();
setState('form');
