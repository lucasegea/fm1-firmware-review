import { readFileSync } from 'node:fs';

export function loadPlan() {
  return JSON.parse(readFileSync(new URL('../fixtures/plan.valid.json', import.meta.url), 'utf8'));
}
