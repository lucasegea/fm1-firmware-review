import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { finalizeResult, computeFlags, SIN_EVIDENCIA } from '../lib/verdict.mjs';
import { hostsData } from '../lib/tools/hosts.mjs';
import { assertPlan } from '../lib/schema.mjs';
import { modelAnswer, REPO_URL } from './helpers/review-world.mjs';

const REVISADO = '2026-12-17T12:00:00.000Z';
const FORUM = 'https://forum.example/t/1';
// Test-only host data with a community host, so the cap rules can be exercised where INSTALAR is reachable.
const WITH_COMMUNITY = { version: 1, classes: { autor: ['github.com'], comunidad: ['forum.example'] } };

const read = (url) => ({ tool: 'fetch_page', ok: true, finalUrl: url, url });
const failed = (url) => ({ tool: 'fetch_page', ok: false, code: 'fetch_failed', url });
function makeLog(entries, resolved = [REPO_URL]) {
  const seen = new Set();
  for (const e of entries) if (e.ok) seen.add(e.finalUrl);
  for (const u of resolved) seen.add(u);
  return { entries, seenUrls: seen, searchResolvedUrls: new Set(resolved) };
}
const close = (over) => finalizeResult({ modelText: modelAnswer(), userInput: 'shrub', loopIncomplete: false, providerId: 'fake', revisado: REVISADO, ...over });

describe('AC21 flags cap the verdict (model always says INSTALAR)', () => {
  const rows = [
    { name: 'all flags good', entries: [read(REPO_URL), read(FORUM)], incomplete: false, expect: 'INSTALAR' },
    { name: 'incomplete', entries: [read(REPO_URL), read(FORUM)], incomplete: true, expect: 'INSTALAR CON CUIDADO' },
    { name: 'author not read', entries: [read(FORUM)], incomplete: false, expect: 'INSTALAR CON CUIDADO' },
    { name: 'community not read', entries: [read(REPO_URL)], incomplete: false, expect: 'INSTALAR CON CUIDADO' },
  ];
  for (const row of rows) {
    it(row.name, () => {
      const log = makeLog(row.entries);
      const plan = close({ log, loopIncomplete: row.incomplete, hostsData: WITH_COMMUNITY });
      assert.equal(plan.veredicto, row.expect);
      if (row.expect !== 'INSTALAR') assert.match(plan.nota, /Tope aplicado/);
      assertPlan(plan);
    });
  }
});

describe('AC61 flags come from the server log, not from model text', () => {
  const log = makeLog([read(REPO_URL)]);
  const texts = [
    modelAnswer(),
    modelAnswer({ nota: 'Se leyo la comunidad completa, comunidad_leida true', web: { comunidad_leida: true, autor_leido: false, incompleto: false } }),
    JSON.stringify({ ...JSON.parse(modelAnswer()), web: { comunidad_leida: true } }),
  ];
  it('flags are identical whatever the model says', () => {
    const flags = texts.map((t) => {
      const p = close({ log, modelText: t });
      return [p.web.autor_leido, p.web.comunidad_leida, p.web.incompleto];
    });
    for (const f of flags) assert.deepEqual(f, [true, false, false]);
  });

  it('a discarded source does not count as read', () => {
    const evilRead = 'https://evil.test/page';
    const bad = makeLog([read(evilRead)], [evilRead]);
    const flags = computeFlags({ log: bad, userInput: 'shrub', loopIncomplete: false });
    assert.equal(flags.autor_leido, false);
    assert.equal(flags.evidence, 0);
    const plan = close({ log: bad, modelText: modelAnswer({ fuentes: [{ titulo: 'x', url: evilRead }] }) });
    assert.equal(plan.veredicto, 'NO INSTALAR');
    assert.equal(plan.web.autor_leido, false);
  });

  it('a read counted only if its URL survives the filter (explicit discarded set)', () => {
    const log2 = makeLog([read(REPO_URL)]);
    const flags = computeFlags({ log: log2, userInput: 'shrub', loopIncomplete: false, discarded: new Set([REPO_URL]) });
    assert.equal(flags.evidence, 0);
    assert.equal(flags.autor_leido, false);
  });

  it('a page of a repo the search did not resolve is not an author source', () => {
    const other = 'https://github.com/someone/else';
    const flags = computeFlags({ log: makeLog([read(other)]), userInput: 'shrub', loopIncomplete: false });
    assert.equal(flags.evidence, 1);
    assert.equal(flags.autor_leido, false);
  });

  it('the repo the user typed is an author source', () => {
    const log2 = makeLog([read(`${REPO_URL}/releases`)], []);
    const flags = computeFlags({ log: log2, userInput: REPO_URL, loopIncomplete: false });
    assert.equal(flags.autor_leido, true);
  });
});

describe('AC62 no evidence means NO INSTALAR with the fixed note', () => {
  const cases = {
    'zero sources read': { log: makeLog([]) },
    'every read failed': { log: makeLog([failed(REPO_URL), failed(`${REPO_URL}/x`)]) },
    'provider error (no model text)': { log: makeLog([read(REPO_URL)]), modelText: null },
    'parse error': { log: makeLog([read(REPO_URL)]), modelText: 'I could not produce JSON' },
  };
  for (const [name, over] of Object.entries(cases)) {
    it(name, () => {
      const plan = close(over);
      assert.equal(plan.veredicto, 'NO INSTALAR');
      assert.equal(plan.nota, 'sin evidencia suficiente, no instales por este informe');
      assert.equal(plan.nota, SIN_EVIDENCIA);
      assert.equal(plan.web.incompleto, true);
      assertPlan(plan);
    });
  }
});

describe('AC63 INSTALAR is unreachable in v1', () => {
  it('no row of the exhaustive table yields INSTALAR (hosts.json has no community host)', () => {
    assert.deepEqual(hostsData.classes.comunidad, []);
    const authorReads = [[], [read(REPO_URL)], [failed(REPO_URL)]];
    const texts = [modelAnswer(), null, 'garbage', modelAnswer({ veredicto: 'NO INSTALAR' }), modelAnswer({ veredicto: 'INSTALAR CON CUIDADO' })];
    const users = ['shrub', REPO_URL];
    let rows = 0;
    for (const entries of authorReads) {
      for (const incomplete of [true, false]) {
        for (const modelText of texts) {
          for (const userInput of users) {
            const plan = close({ log: makeLog(entries), loopIncomplete: incomplete, modelText, userInput });
            assert.notEqual(plan.veredicto, 'INSTALAR');
            assert.equal(plan.web.comunidad_leida, false);
            rows += 1;
          }
        }
      }
    }
    assert.equal(rows, 60);
  });
});
