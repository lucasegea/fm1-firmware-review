import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan, assertPlan, validate, SchemaError, PLAN_SCHEMA } from '../lib/schema.mjs';
import { AVISO } from '../public/disclaimer.mjs';
import { loadPlan } from './helpers/fixture.mjs';

const codes = (errs) => errs.map((e) => `${e.path}:${e.code}`);

test('AC1 valid fixture is accepted', () => {
  const r = validatePlan(loadPlan());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test('AC1 fixture has the nine desktop keys plus web', () => {
  assert.deepEqual(
    Object.keys(loadPlan()).sort(),
    ['antes', 'despues', 'durante', 'firmware', 'instalador', 'nota', 'rescate', 'si_falla', 'veredicto', 'web'],
  );
});

test('AC2 veredicto outside the three exact strings is rejected', () => {
  for (const bad of ['instalar', 'INSTALAR ', 'SI', '']) {
    const p = loadPlan();
    p.veredicto = bad;
    assert.ok(codes(validatePlan(p).errors).includes('$.veredicto:enum'), bad);
  }
});

test('AC2 missing required key is rejected by name', () => {
  const p = loadPlan();
  delete p.rescate;
  assert.deepEqual(codes(validatePlan(p).errors), ['$.rescate:required']);
});

test('AC2 antes as list of strings is rejected', () => {
  const p = loadPlan();
  p.antes = ['solo texto'];
  assert.ok(codes(validatePlan(p).errors).includes('$.antes[0]:type'));
});

test('extra keys are rejected at both levels', () => {
  const p = loadPlan();
  p.extra = 1;
  p.web.extra = 1;
  assert.deepEqual(codes(validatePlan(p).errors).sort(), ['$.extra:additionalProperties', '$.web.extra:additionalProperties']);
});

test('non-http url schemes are rejected in fuentes and antes', () => {
  const p = loadPlan();
  p.web.fuentes[0].url = 'javascript:alert(1)';
  p.antes[0].url = 'data:text/html,x';
  const c = codes(validatePlan(p).errors);
  assert.ok(c.includes('$.web.fuentes[0].url:pattern'));
  assert.ok(c.includes('$.antes[0].url:pattern'));
});

test('AC46 schema const for web.aviso equals the code constant', () => {
  assert.equal(PLAN_SCHEMA.properties.web.properties.aviso.const, AVISO);
  const p = loadPlan();
  p.web.aviso = 'otro texto';
  assert.deepEqual(codes(validatePlan(p).errors), ['$.web.aviso:const']);
});

test('assertPlan throws a named error without echoing values', () => {
  const p = loadPlan();
  p.nota = 5;
  p.veredicto = 'sk-SECRETSENTINEL';
  assert.throws(() => assertPlan(p), (e) => e instanceof SchemaError && e.name === 'SchemaError' && !e.message.includes('SECRETSENTINEL'));
});

test('validator refuses schema keywords it does not implement', () => {
  assert.throws(() => validate({ type: 'string', format: 'uri' }, 'x'), /unsupported schema keyword/);
});
