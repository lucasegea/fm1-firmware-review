import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capVerdict } from '../public/verdict-cap.mjs';

const ok = { veredicto: 'INSTALAR', autor_leido: true, comunidad_leida: true, incompleto: false, nota: 'todo bien' };

test('INSTALAR passes only with author, community and complete', () => {
  assert.deepEqual(capVerdict(ok), { veredicto: 'INSTALAR', nota: 'todo bien', capped: false });
});

test('every other flag combination caps INSTALAR with a reason', () => {
  for (const autor_leido of [true, false]) for (const comunidad_leida of [true, false]) for (const incompleto of [true, false]) {
    if (autor_leido && comunidad_leida && !incompleto) continue;
    const r = capVerdict({ ...ok, autor_leido, comunidad_leida, incompleto });
    assert.equal(r.veredicto, 'INSTALAR CON CUIDADO');
    assert.equal(r.capped, true);
    assert.match(r.nota, /^Tope aplicado: /);
    assert.ok(r.nota.endsWith('todo bien'));
  }
});

test('note names the failing reason', () => {
  assert.match(capVerdict({ ...ok, comunidad_leida: false }).nota, /comunidad/);
  assert.match(capVerdict({ ...ok, autor_leido: false }).nota, /autor/);
  assert.match(capVerdict({ ...ok, incompleto: true }).nota, /incompleta/);
});

test('non-boolean flags count as not read', () => {
  assert.equal(capVerdict({ ...ok, comunidad_leida: 'true' }).veredicto, 'INSTALAR CON CUIDADO');
  assert.equal(capVerdict({ ...ok, incompleto: undefined }).veredicto, 'INSTALAR CON CUIDADO');
});

test('other verdicts are never raised', () => {
  for (const v of ['INSTALAR CON CUIDADO', 'NO INSTALAR']) {
    assert.equal(capVerdict({ ...ok, veredicto: v }).veredicto, v);
    assert.equal(capVerdict({ ...ok, veredicto: v, autor_leido: false }).veredicto, v);
  }
});

test('unknown verdict falls to NO INSTALAR', () => {
  assert.equal(capVerdict({ ...ok, veredicto: 'quizas' }).veredicto, 'NO INSTALAR');
  assert.equal(capVerdict(undefined).veredicto, 'NO INSTALAR');
});

test('capping is idempotent', () => {
  const once = capVerdict({ ...ok, comunidad_leida: false });
  const twice = capVerdict({ ...ok, comunidad_leida: false, nota: once.nota });
  assert.equal(twice.nota, once.nota);
});

test('module has no node imports (browser-servable)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/verdict-cap.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bimport\b|require\(|process\./);
});
