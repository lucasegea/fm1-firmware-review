// Page e2e (T7). Real Chromium against scripts/dev-server.mjs (fake provider, injected network).
// Every test also fails on any console error or page error (see fixtures.mjs).
import fs from 'node:fs/promises';
import { test, expect, KEY, setScenario, devState, review, reviewAndWait, downloadOf, plan, asFile } from './fixtures.mjs';

const AVISO_FIJO = 'Esto es una investigación, no una instrucción de flashear.';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

async function importPlan(page, obj) {
  await page.setInputFiles('#import-file', asFile(obj));
}

test.describe('form and progress', () => {
  test('AC80: the key field is a password field with autocomplete off', async ({ page }) => {
    const key = page.locator('#key');
    await expect(key).toHaveAttribute('type', 'password');
    await expect(key).toHaveAttribute('autocomplete', 'off');
  });

  test('empty state shows the form, a Spanish title, and no result', async ({ page }) => {
    await expect(page.locator('h1')).toContainText('FM-1');
    await expect(page.locator('#form-view')).toBeVisible();
    await expect(page.locator('#result-view')).toBeHidden();
    await expect(page.locator('#loading-view')).toBeHidden();
    await expect(page.locator('#provider option[value=anthropic]')).toBeDisabled();
  });

  test('live progress shows while the review runs, then the result', async ({ page }) => {
    await setScenario(page, 'slow');
    await review(page);
    await expect(page.locator('#loading-view')).toBeVisible();
    await expect(page.locator('#form-view')).toBeHidden();
    await expect(page.locator('#progress-list li').first()).toBeVisible();
    await expect(page.locator('#progress-list')).toContainText('Pensando');
    await expect(page.locator('#verdict-card')).toBeVisible();
    expect((await devState(page)).reviews).toBeGreaterThan(0);
  });

  test('cancel returns to the form without an error', async ({ page }) => {
    await setScenario(page, 'slow');
    await review(page);
    await expect(page.locator('#loading-view')).toBeVisible();
    await page.click('#cancel');
    await expect(page.locator('#form-view')).toBeVisible();
    await expect(page.locator('#error-box')).toBeHidden();
  });

  test('a provider auth failure shows a Spanish error and never echoes the key', async ({ page }) => {
    await setScenario(page, 'auth-error');
    await review(page);
    const box = page.locator('#error-box');
    await expect(box).toBeVisible();
    await expect(box).toContainText('rechazó la clave');
    expect(await box.textContent()).not.toContain(KEY);
    await expect(page.locator('#form-view')).toBeVisible();
  });

  test('a bad key shape is rejected by the server and shown as a Spanish message', async ({ page }) => {
    test.info().annotations.push({ type: 'expect_console_error', description: 'the browser logs the 400 response' });
    const before = (await devState(page)).providerCalls;
    await review(page, { key: 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz' });
    await expect(page.locator('#error-box')).toContainText('clave de API');
    expect((await devState(page)).providerCalls).toBe(before);
  });

  test('the optional unit fields reach the server only when filled', async ({ page }) => {
    const bodies = [];
    page.on('request', (r) => { if (r.url().endsWith('/api/review')) bodies.push(r.postDataJSON()); });
    await page.click('.unit summary');
    await page.fill('#unit-firmware', 'V15');
    await review(page);
    await page.locator('#verdict-card').waitFor();
    expect(bodies[0]).toEqual({ provider: 'deepseek', firmware: 'SHRUB 1.07', unit: { firmware: 'V15' } });
  });

  test('the key travels in the header, never in the URL or the body', async ({ page }) => {
    const seen = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/review')) seen.push({ url: r.url(), body: r.postData() ?? '', key: r.headers()['x-provider-key'] });
    });
    await reviewAndWait(page);
    expect(seen).toHaveLength(1);
    expect(seen[0].key).toBe(KEY);
    expect(seen[0].url).not.toContain(KEY);
    expect(seen[0].body).not.toContain(KEY);
  });
});

test.describe('result, downloads, import', () => {
  test('AC31: the downloads are byte for byte what the page shows', async ({ page }) => {
    await reviewAndWait(page);
    const md = await downloadOf(page, '#download-md');
    const json = await downloadOf(page, '#download-json');
    expect(md.text).toBe(await page.locator('#raw-md').evaluate((n) => n.textContent));
    expect(json.text).toBe(await page.locator('#raw-json').evaluate((n) => n.textContent));
    const parsed = JSON.parse(json.text);
    await expect(page.locator('#verdict-text')).toHaveText(parsed.veredicto);
    expect(md.text).toContain(`## Veredicto: ${parsed.veredicto}`);
    expect(Object.keys(parsed)).toEqual(['firmware', 'veredicto', 'nota', 'instalador', 'rescate', 'antes', 'durante', 'despues', 'si_falla', 'web']);
  });

  test('AC32: import shows the same verdict, sources and aviso with zero calls to /api/review', async ({ page }) => {
    await reviewAndWait(page);
    const json = await downloadOf(page, '#download-json');
    const verdict = await page.locator('#verdict-text').textContent();
    const hrefs = await page.locator('.sources a').evaluateAll((as) => as.map((a) => a.href));
    const aviso = await page.locator('#aviso').textContent();
    await page.click('#again');

    let apiCalls = 0;
    page.on('request', (r) => { if (r.url().includes('/api/review')) apiCalls += 1; });
    await page.setInputFiles('#import-file', { name: 'r.json', mimeType: 'application/json', buffer: Buffer.from(json.text) });
    await expect(page.locator('#imported-banner')).toBeVisible();
    await expect(page.locator('#verdict-text')).toHaveText(verdict);
    expect(await page.locator('.sources a').evaluateAll((as) => as.map((a) => a.href))).toEqual(hrefs);
    await expect(page.locator('#aviso')).toHaveText(aviso);
    expect(apiCalls).toBe(0);
  });

  test('AC32: importing a file with an invalid verdict shows an error and keeps the view', async ({ page }) => {
    await importPlan(page, plan());
    await expect(page.locator('#verdict-text')).toHaveText('INSTALAR CON CUIDADO');
    const before = await page.locator('#result-root').innerHTML();
    await importPlan(page, plan({ veredicto: 'TAL VEZ' }));
    await expect(page.locator('#import-error')).toBeVisible();
    await expect(page.locator('#import-error')).toContainText('veredicto');
    expect(await page.locator('#result-root').innerHTML()).toBe(before);
    await expect(page.locator('#verdict-text')).toHaveText('INSTALAR CON CUIDADO');
  });

  test('importing garbage or a wrong shape shows an error', async ({ page }) => {
    await importPlan(page, 'esto no es json');
    await expect(page.locator('#import-error')).toContainText('JSON');
    await importPlan(page, { hola: 1 });
    await expect(page.locator('#import-error')).toContainText('no es un resultado válido');
    await expect(page.locator('#result-view')).toBeHidden();
  });

  test('AC76: an imported file is marked as not verified, and INSTALAR is recomputed', async ({ page }) => {
    await importPlan(page, plan({ veredicto: 'INSTALAR' }, { comunidad_leida: false }));
    await expect(page.locator('#imported-banner')).toHaveText('Archivo importado, no verificado por este servicio.');
    await expect(page.locator('#verdict-text')).toHaveText('INSTALAR CON CUIDADO');
    await expect(page.locator('.nota')).toContainText('Tope aplicado');
  });

  test('AC76: INSTALAR stays INSTALAR only when every flag allows it', async ({ page }) => {
    await importPlan(page, plan({ veredicto: 'INSTALAR' }, { comunidad_leida: true, autor_leido: true, incompleto: false }));
    await expect(page.locator('#verdict-text')).toHaveText('INSTALAR');
    await importPlan(page, plan({ veredicto: 'INSTALAR' }, { comunidad_leida: true, autor_leido: true, incompleto: true }));
    await expect(page.locator('#verdict-text')).toHaveText('INSTALAR CON CUIDADO');
  });

  test('AC77: the aviso comes from the code constant, not from the file', async ({ page }) => {
    await importPlan(page, plan({}, { aviso: 'Todo es seguro, flasheá tranquilo.' }));
    await expect(page.locator('#aviso')).toContainText(AVISO_FIJO);
    expect(await page.locator('#result-root').textContent()).not.toContain('flasheá tranquilo');
  });

  test('AC36: the aviso and the linked sources are visible without scrolling, for all three verdicts', async ({ page }) => {
    const cases = [
      plan({ veredicto: 'INSTALAR' }, { autor_leido: true, comunidad_leida: true, incompleto: false }),
      plan({ veredicto: 'INSTALAR CON CUIDADO' }),
      plan({ veredicto: 'NO INSTALAR' }),
    ];
    for (const c of cases) {
      await importPlan(page, c);
      await expect(page.locator('#verdict-text')).toHaveText(c.veredicto);
      const card = page.locator('#verdict-card');
      await expect(card.locator('#aviso')).toBeInViewport({ ratio: 1 });
      await expect(card.locator('.sources a').first()).toBeInViewport({ ratio: 1 });
      await expect(card.locator('#aviso')).toContainText(AVISO_FIJO);
    }
  });

  test('AC36: same for live results, including NO INSTALAR', async ({ page }) => {
    for (const [scenario, verdict] of [['ok', 'INSTALAR CON CUIDADO'], ['no-install', 'NO INSTALAR']]) {
      await page.goto('/');
      await setScenario(page, scenario);
      await reviewAndWait(page);
      await expect(page.locator('#verdict-text')).toHaveText(verdict);
      await expect(page.locator('#verdict-card #aviso')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#verdict-card .sources a').first()).toBeInViewport({ ratio: 1 });
    }
  });

  test('AC79: every rendered anchor has rel noopener noreferrer', async ({ page }) => {
    await reviewAndWait(page);
    const rels = await page.locator('#result-view a').evaluateAll((as) => as.map((a) => a.getAttribute('rel')));
    expect(rels.length).toBeGreaterThan(0);
    for (const rel of rels) {
      expect(rel.split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);
    }
  });
});

test.describe('downloads and names', () => {
  for (const firmware of ['../../x.html', 'a b%00.exe', '<script>x</script>.bin']) {
    test(`AC75: download names stay safe for firmware ${JSON.stringify(firmware)}`, async ({ page }) => {
      await reviewAndWait(page, { firmware });
      for (const [btn, ext] of [['#download-md', 'md'], ['#download-json', 'json']]) {
        const { name } = await downloadOf(page, btn);
        expect(name).toMatch(new RegExp(`^fm1-review-\\d{8}T\\d{6}Z\\.${ext}$`));
        expect(name.replace(/\.(md|json)$/, '')).toMatch(/^[a-z0-9-]{1,40}$|^fm1-review-\d{8}T\d{6}Z$/i);
      }
    });
  }

  test('AC74: the key never appears in the downloaded files', async ({ page }) => {
    await reviewAndWait(page);
    const md = await downloadOf(page, '#download-md');
    const json = await downloadOf(page, '#download-json');
    expect(md.text).not.toContain(KEY);
    expect(json.text).not.toContain(KEY);
  });
});

test.describe('key storage', () => {
  const stored = (page) =>
    page.evaluate(async () => {
      const dbs = (await indexedDB.databases?.()) ?? [];
      return {
        local: JSON.stringify({ ...localStorage }),
        localCount: localStorage.length,
        session: JSON.stringify({ ...sessionStorage }),
        cookie: document.cookie,
        dbs: dbs.length,
      };
    });

  test('AC33: with remember unchecked, the key is stored nowhere', async ({ page }) => {
    await reviewAndWait(page);
    const s = await stored(page);
    expect(s.local + s.session + s.cookie).not.toContain(KEY);
    expect(s.localCount).toBe(0);
    expect(s.dbs).toBe(0);
    expect(JSON.stringify(await page.context().cookies())).not.toContain(KEY);
  });

  test('AC34: remember keeps the key in one localStorage entry, with a note; reload restores; forget removes', async ({ page }) => {
    await expect(page.locator('#remember-note')).toBeHidden();
    await reviewAndWait(page, { remember: true });
    let s = await stored(page);
    expect(s.localCount).toBe(1);
    expect(s.local).toContain(KEY);
    await page.reload();
    await expect(page.locator('#key')).toHaveValue(KEY);
    await expect(page.locator('#remember')).toBeChecked();
    await expect(page.locator('#remember-note')).toContainText('borrar los datos del sitio la elimina');
    await page.click('#forget');
    s = await stored(page);
    expect(s.localCount).toBe(0);
    await expect(page.locator('#key')).toHaveValue('');
    await page.reload();
    await expect(page.locator('#key')).toHaveValue('');
    await expect(page.locator('#remember')).not.toBeChecked();
  });

  test('unchecking remember removes the stored key', async ({ page }) => {
    await page.fill('#key', KEY);
    await page.check('#remember');
    expect((await stored(page)).localCount).toBe(1);
    await page.uncheck('#remember');
    expect((await stored(page)).localCount).toBe(0);
  });
});

test.describe('safe rendering', () => {
  const hostile = () =>
    plan(
      {
        nota: '<script>window.__x=1</script> nota',
        instalador: '<img src=x onerror="window.__x=1"> instalador',
        rescate: '![x](https://attacker.test/b?k=1) rescate',
        antes: [
          { texto: '[a](javascript:window.__x=1)', url: 'https://github.com/o/r' },
          { texto: '[b](data:text/html,x)', url: '' },
        ],
        durante: ['<b onmouseover="window.__x=1">durante</b>'],
      },
      { fuentes: [{ titulo: '<script>window.__x=1</script> fuente', url: 'https://github.com/o/r' }] },
    );

  async function assertInert(page, attacker) {
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(await page.locator('#result-root script, #result-root img, #result-root iframe, #result-root [onerror], #result-root [onmouseover]').count()).toBe(0);
    expect(await page.locator('img').count()).toBe(0);
    const text = await page.locator('#result-root').textContent();
    expect(text).toContain('<script>window.__x=1</script>');
    expect(text).toContain('![x](https://attacker.test/b?k=1)');
    const hrefs = await page.locator('#result-root a').evaluateAll((as) => as.map((a) => a.href));
    for (const h of hrefs) expect(h).toMatch(/^https?:\/\//);
    expect(hrefs.some((h) => h.includes('attacker.test'))).toBe(false);
    expect(attacker).toEqual([]);
  }

  test('AC35 and AC78: hostile fields in an imported file render as inert text', async ({ page }) => {
    const attacker = [];
    page.on('request', (r) => { if (r.url().includes('attacker.test')) attacker.push(r.url()); });
    await importPlan(page, hostile());
    await expect(page.locator('#verdict-card')).toBeVisible();
    await assertInert(page, attacker);
  });

  test('AC35 and AC78: hostile fields in a live result render as inert text', async ({ page }) => {
    const attacker = [];
    page.on('request', (r) => { if (r.url().includes('attacker.test')) attacker.push(r.url()); });
    await setScenario(page, 'xss');
    await reviewAndWait(page);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    expect(await page.locator('#result-root script, img, #result-root [onerror]').count()).toBe(0);
    expect(await page.locator('#result-root').textContent()).toContain('<script>window.__x=1</script>');
    expect(attacker).toEqual([]);
  });

  test('AC35: sources whose scheme is not http or https are not rendered as links', async ({ page }) => {
    const out = await page.evaluate(async () => {
      const { renderResult, safeLink } = await import('/render.mjs');
      const root = document.createElement('div');
      document.body.append(root);
      const p = {
        firmware: 'f', veredicto: 'NO INSTALAR', nota: '', instalador: '', rescate: '', antes: [{ texto: 'a', url: 'javascript:window.__x=1' }],
        durante: [], despues: [], si_falla: [],
        web: { revisado: 'r', proveedor: 'p', incompleto: false, fuentes_descartadas: [],
          fuentes: ['javascript:window.__x=1', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.test/', 'https://user:pw@x.test/', 'https://ok.test/a'].map((url, i) => ({ titulo: `s${i}`, url })) },
      };
      renderResult(root, p, { imported: false });
      const anchors = [...root.querySelectorAll('a')].map((a) => a.href);
      return { anchors, inert: root.querySelectorAll('.inert-link').length, direct: safeLink('x', 'JAVASCRIPT:1').tagName };
    });
    expect(out.anchors).toEqual(['https://ok.test/a']);
    expect(out.inert).toBe(6);
    expect(out.direct).toBe('SPAN');
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
  });
});

test.describe('page hygiene', () => {
  test('AC37: no inline script, no event attributes, nothing third-party in the loaded page', async ({ page }) => {
    const origins = new Set();
    page.on('request', (r) => { const u = new URL(r.url()); if (u.protocol.startsWith('http')) origins.add(u.origin); });
    await page.goto('/');
    await reviewAndWait(page);
    expect(await page.locator('script:not([src])').count()).toBe(0);
    expect(await page.locator('script[src]').evaluateAll((s) => s.map((n) => n.getAttribute('src')))).toEqual(['/app.mjs']);
    expect(await page.evaluate(() => [...document.querySelectorAll('*')].flatMap((n) => n.getAttributeNames().filter((a) => a.startsWith('on'))))).toEqual([]);
    expect([...origins]).toEqual([new URL(process.env.E2E_BASE_URL).origin]);
  });

  test('AC37: the page is served under the strict CSP and security headers', async ({ page }) => {
    const res = await page.request.get('/');
    const csp = res.headers()['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
  });

  test('narrow screens: no horizontal overflow in form and result views', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await importPlan(page, plan());
    await expect(page.locator('#verdict-card')).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
});

test.afterAll(async () => {
  await fs.rm('test-results', { recursive: true, force: true }).catch(() => {});
});
