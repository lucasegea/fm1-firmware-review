// Keeps public/validate.mjs in step with schema/plan.schema.json (node only, no browser).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { validatePlan } from '../../public/validate.mjs';
import { assertPlan as schemaValidate } from '../../lib/schema.mjs';

const valid = JSON.parse(fs.readFileSync(new URL('../fixtures/plan.valid.json', import.meta.url), 'utf8'));
const clone = () => structuredClone(valid);
const mutations = {
  'bad verdict': (p) => { p.veredicto = 'TAL VEZ'; },
  'missing key': (p) => { delete p.nota; },
  'extra key': (p) => { p.extra = 1; },
  'antes as strings': (p) => { p.antes = ['x']; },
  'antes url not http': (p) => { p.antes[0].url = 'javascript:alert(1)'; },
  'fuente url not http': (p) => { p.web.fuentes[0].url = 'data:text/html,x'; },
  'fuente without title': (p) => { p.web.fuentes[0].titulo = ''; },
  'web extra key': (p) => { p.web.extra = 1; },
  'web missing flag': (p) => { delete p.web.autor_leido; },
  'flag not boolean': (p) => { p.web.incompleto = 'no'; },
  'bad date': (p) => { p.web.revisado = 'ayer'; },
  'schema_version 2': (p) => { p.web.schema_version = 2; },
  'nota too long': (p) => { p.nota = 'x'.repeat(2001); },
  'too many lines': (p) => { p.durante = Array(31).fill('x'); },
  'empty line': (p) => { p.despues = ['']; },
  'firmware empty': (p) => { p.firmware = ''; },
  'not an object': () => 'nope',
};

test('the valid fixture passes both validators', () => {
  expect(validatePlan(valid).ok).toBe(true);
});

for (const [name, mutate] of Object.entries(mutations)) {
  test(`same verdict as the schema validator: ${name}`, () => {
    let p = clone();
    const maybe = mutate(p);
    if (typeof maybe === 'string') p = maybe;
    let schemaOk = true;
    try { schemaValidate(p); } catch { schemaOk = false; }
    expect(validatePlan(p).ok).toBe(schemaOk);
    expect(schemaOk).toBe(false);
  });
}

test('the one allowed difference: a different aviso is accepted by the page validator', () => {
  const p = clone();
  p.web.aviso = 'otro texto';
  expect(validatePlan(p).ok).toBe(true);
});
