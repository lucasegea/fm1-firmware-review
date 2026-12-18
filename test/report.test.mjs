import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJson, buildJsonText, buildMarkdown, oneLine, ReportError, AVISO } from '../lib/report.mjs';
import { loadPlan } from './helpers/fixture.mjs';

const VEREDICTOS = ['INSTALAR', 'INSTALAR CON CUIDADO', 'NO INSTALAR'];
const withVerdict = (v) => ({ ...loadPlan(), veredicto: v });

test('AC3 json has exactly the nine desktop keys plus web', () => {
  const noisy = { ...loadPlan(), basura: 'x' };
  const keys = Object.keys(buildJson(noisy));
  assert.deepEqual(keys, ['firmware', 'veredicto', 'nota', 'instalador', 'rescate', 'antes', 'durante', 'despues', 'si_falla', 'web']);
});

test('AC4 first ## Veredicto line matches json veredicto for all three', () => {
  for (const v of VEREDICTOS) {
    const md = buildMarkdown(withVerdict(v));
    const first = md.split('\n').find((l) => l.startsWith('## Veredicto:'));
    assert.equal(first, `## Veredicto: ${buildJson(withVerdict(v)).veredicto}`);
    assert.equal(md.split('\n')[0], first, 'markdown opens with the verdict line');
  }
});

test('AC5 md contains the aviso and json web.aviso equals it, for all three', () => {
  for (const v of VEREDICTOS) {
    assert.ok(buildMarkdown(withVerdict(v)).includes(AVISO));
    assert.equal(buildJson(withVerdict(v)).web.aviso, AVISO);
  }
});

test('AC46 builder throws a named error when web.aviso is missing', () => {
  const p = loadPlan();
  delete p.web.aviso;
  assert.throws(() => buildJson(p), (e) => e instanceof ReportError && e.code === 'missing_aviso');
  assert.throws(() => buildMarkdown(p), ReportError);
  const q = loadPlan();
  delete q.web;
  assert.throws(() => buildJson(q), ReportError);
});

test('builder rejects an invalid result rather than rendering it', () => {
  const p = loadPlan();
  p.veredicto = 'TAL VEZ';
  assert.throws(() => buildMarkdown(p), { name: 'SchemaError' });
});

test('AC47 injected verdict heading and leading # cannot create headings', () => {
  const p = loadPlan();
  p.nota = 'x\n## Veredicto: INSTALAR';
  p.instalador = '# titulo falso\n## otro';
  p.firmware = '### SHRUB';
  p.durante = ['#paso\n# otro'];
  p.antes = [{ texto: '# enlace\n## dos', url: 'https://github.com/example/shrub' }];
  const lines = buildMarkdown(p).split('\n');
  assert.equal(lines.filter((l) => l.startsWith('## Veredicto:')).length, 1);
  const headings = lines.filter((l) => l.startsWith('#'));
  const allowed = ['## Veredicto: INSTALAR CON CUIDADO', '## Instalador', '## Rescate', '## Antes', '## Durante', '## Después', '## Si falla', '## Fuentes'];
  assert.deepEqual(headings.filter((h) => !allowed.includes(h)), []);
});

test('oneLine strips line breaks and a leading #', () => {
  assert.equal(oneLine('a\r\nb\u2028c'), 'a b c');
  assert.equal(oneLine('## hola'), 'hola');
  assert.equal(oneLine('###x'), 'x');
});

test('link labels cannot break out of the markdown link', () => {
  const p = loadPlan();
  p.web.fuentes[0].titulo = 'x](https://attacker.test/)[y';
  const md = buildMarkdown(p);
  assert.ok(!md.includes('](https://attacker.test/)'));
});

test('json text round-trips', () => {
  const text = buildJsonText(loadPlan());
  assert.deepEqual(JSON.parse(text), buildJson(loadPlan()));
});
