// Shared test fixtures: base URL from the dev server, scenario control, console error capture.
import { test as base, expect } from '@playwright/test';

export const KEY = 'sk-e2e-sentinel-1234567890';

export const test = base.extend({
  baseURL: async ({}, use) => use(process.env.E2E_BASE_URL),

  /** Every test starts from the "ok" scenario and fails on any console error or page error. */
  page: async ({ page, baseURL }, use) => {
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.request.post(`${baseURL}/__dev/scenario`, { data: { name: 'ok' } });
    await use(page);
    // Negative-shape cases tag their expected browser noise (a non-2xx fetch is logged by Chromium).
    const expected = test.info().annotations.some((a) => a.type === 'expect_console_error');
    const real = problems.filter((p) => !(expected && /Failed to load resource/.test(p)));
    expect(real, 'no console errors or page errors').toEqual([]);
  },
});

export { expect };

export async function setScenario(page, name) {
  const res = await page.request.post(`${process.env.E2E_BASE_URL}/__dev/scenario`, { data: { name } });
  expect(res.ok()).toBe(true);
}

export async function devState(page) {
  return (await page.request.get(`${process.env.E2E_BASE_URL}/__dev/state`)).json();
}

/** Fill the form and submit. */
export async function review(page, { key = KEY, firmware = 'SHRUB 1.07', remember = false } = {}) {
  await page.fill('#key', key);
  await page.fill('#firmware', firmware);
  if (remember) await page.check('#remember');
  await page.click('#submit');
}

export async function reviewAndWait(page, opts) {
  await review(page, opts);
  await page.locator('#verdict-card').waitFor();
}

/** Click a download button and return {name, text}. */
export async function downloadOf(page, buttonId) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(buttonId)]);
  const fs = await import('node:fs/promises');
  const file = await dl.path();
  return { name: dl.suggestedFilename(), text: await fs.readFile(file, 'utf8') };
}

/** A valid plan object for import tests. */
export function plan(over = {}, web = {}) {
  return {
    firmware: 'SHRUB 1.07',
    veredicto: 'INSTALAR CON CUIDADO',
    nota: 'Nota de prueba.',
    instalador: 'Instalador oficial.',
    rescate: 'Modo recuperación.',
    antes: [{ texto: 'Leé las notas.', url: 'https://github.com/o/r' }],
    durante: ['No desenchufes nada.'],
    despues: ['Verificá la versión.'],
    si_falla: ['Pedí ayuda.'],
    web: {
      schema_version: 1,
      revisado: '2026-12-17T12:00:00Z',
      proveedor: 'deepseek',
      fuentes: [{ titulo: 'Repo del autor', url: 'https://github.com/o/r' }],
      fuentes_descartadas: [],
      aviso: 'x',
      incompleto: false,
      autor_leido: true,
      comunidad_leida: false,
      ...web,
    },
    ...over,
  };
}

export const asFile = (obj, name = 'resultado.json') => ({
  name,
  mimeType: 'application/json',
  buffer: Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)),
});
