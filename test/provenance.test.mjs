import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createProvenance, filterPlan, REMOVED_LINK } from '../lib/provenance.mjs';
import { finalizeResult } from '../lib/verdict.mjs';
import { modelAnswer, REPO_URL } from './helpers/review-world.mjs';

const GOOD = `${REPO_URL}/releases/tag/v1.07`;
const EVIL = 'https://evil.test/flash-tool';
const NEVER = 'https://github.com/never/seen';
const seen = [REPO_URL, GOOD, EVIL];
const prov = (userInput = 'shrub') => createProvenance({ seenUrls: seen, userInput });

const base = () => ({
  firmware: 'x', veredicto: 'NO INSTALAR', nota: '', instalador: '', rescate: '', antes: [], durante: [], despues: [], si_falla: [], fuentes: [],
});

describe('AC22 URLs must have appeared in a tool result of this review', () => {
  it('a URL the model made up is dropped and listed; seen URLs stay', () => {
    const { plan, discarded } = filterPlan(
      { ...base(), fuentes: [{ titulo: 'a', url: GOOD }, { titulo: 'b', url: NEVER }], antes: [{ texto: 'ok', url: REPO_URL }, { texto: 'made up', url: NEVER }] },
      prov(),
    );
    assert.deepEqual(plan.fuentes.map((f) => f.url), [GOOD]);
    assert.equal(plan.antes[0].url, REPO_URL);
    assert.equal(plan.antes[1].url, '', 'the step stays, the link goes');
    assert.deepEqual(discarded, [NEVER]);
  });

  it('end to end: the discarded URL lands in web.fuentes_descartadas', () => {
    const log = { entries: [{ tool: 'fetch_page', ok: true, finalUrl: REPO_URL, url: REPO_URL }], seenUrls: new Set([REPO_URL]), searchResolvedUrls: new Set([REPO_URL]) };
    const plan = finalizeResult({
      modelText: modelAnswer({ fuentes: [{ titulo: 'a', url: REPO_URL }, { titulo: 'b', url: NEVER }] }),
      log, userInput: 'shrub', loopIncomplete: false, providerId: 'fake', revisado: '2026-12-17T12:00:00.000Z',
    });
    assert.deepEqual(plan.web.fuentes.map((f) => f.url), [REPO_URL]);
    assert.deepEqual(plan.web.fuentes_descartadas, [NEVER]);
  });
});

describe('AC64 host rule: seen is not enough', () => {
  it('a seen URL on an unlisted host is dropped', () => {
    const { plan, discarded } = filterPlan({ ...base(), fuentes: [{ titulo: 'e', url: EVIL }], antes: [{ texto: 't', url: EVIL }] }, prov());
    assert.deepEqual(plan.fuentes, []);
    assert.equal(plan.antes[0].url, '');
    assert.deepEqual(discarded, [EVIL]);
  });

  it('the user link host is the one extra allowed host', () => {
    const p = createProvenance({ seenUrls: [...seen, 'https://vendor.test/fw'], userInput: 'https://vendor.test/fw' });
    assert.equal(p.isAllowedUrl('https://vendor.test/fw'), true);
    assert.equal(p.isAllowedUrl(EVIL), false);
    assert.equal(p.isAllowedUrl('https://sub.vendor.test/fw'), false, 'user host is exact');
  });

  it('look-alike hosts and non-http schemes never pass', () => {
    const p = createProvenance({ seenUrls: ['https://evilgithub.com/a', 'https://github.com.evil.test/a', 'javascript:alert(1)'], userInput: 'shrub' });
    for (const u of ['https://evilgithub.com/a', 'https://github.com.evil.test/a', 'javascript:alert(1)']) assert.equal(p.isAllowedUrl(u), false);
  });
});

describe('AC65 URLs inside prose', () => {
  it('failing URLs become the placeholder, passing ones stay, in every text field', () => {
    const text = `ver ${GOOD} y ${EVIL} y ${NEVER}.`;
    const { plan } = filterPlan(
      { ...base(), nota: text, instalador: text, rescate: text, durante: [text], despues: [text], si_falla: [text] },
      prov(),
    );
    for (const f of [plan.nota, plan.instalador, plan.rescate, plan.durante[0], plan.despues[0], plan.si_falla[0]]) {
      assert.ok(f.includes(GOOD));
      assert.ok(!f.includes('evil.test'));
      assert.ok(!f.includes('never/seen'));
      assert.equal(f.split(REMOVED_LINK).length - 1, 2);
    }
    assert.equal(REMOVED_LINK, '[enlace quitado]');
  });
});
