// Minimal JSON Schema validator (zero dependencies) for schema/plan.schema.json.
// Supports only the keywords the schema uses; an unsupported keyword throws, so the
// schema file cannot silently drift past what the validator enforces.
// Error messages carry paths and codes, never the offending values (keys must not leak).

import { readFileSync } from 'node:fs';

const SUPPORTED = new Set([
  '$schema', '$defs', '$ref', 'title', 'description',
  'type', 'enum', 'const',
  'minLength', 'maxLength', 'pattern',
  'minItems', 'maxItems', 'items',
  'required', 'properties', 'additionalProperties',
]);

export class SchemaError extends Error {
  constructor(errors) {
    super('schema validation failed: ' + errors.map((e) => `${e.path} ${e.code}`).join(', '));
    this.name = 'SchemaError';
    this.errors = errors;
  }
}

export const PLAN_SCHEMA = JSON.parse(
  readFileSync(new URL('../schema/plan.schema.json', import.meta.url), 'utf8'),
);

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function typeMatches(want, v) {
  const got = typeOf(v);
  return want === got || (want === 'number' && got === 'integer');
}

function resolveRef(root, ref) {
  if (!ref.startsWith('#/')) throw new Error('unsupported $ref');
  return ref.slice(2).split('/').reduce((node, k) => {
    if (node == null || !(k in node)) throw new Error('unresolved $ref');
    return node[k];
  }, root);
}

function walk(root, schema, data, path, errors) {
  for (const k of Object.keys(schema)) {
    if (!SUPPORTED.has(k)) throw new Error(`unsupported schema keyword: ${k}`);
  }
  if (schema.$ref) return walk(root, resolveRef(root, schema.$ref), data, path, errors);

  const fail = (code) => errors.push({ path, code });

  if (schema.type && !typeMatches(schema.type, data)) return fail('type');
  if ('const' in schema && data !== schema.const) fail('const');
  if (schema.enum && !schema.enum.includes(data)) fail('enum');

  if (typeof data === 'string') {
    if (schema.minLength != null && data.length < schema.minLength) fail('minLength');
    if (schema.maxLength != null && data.length > schema.maxLength) fail('maxLength');
    if (schema.pattern && !new RegExp(schema.pattern).test(data)) fail('pattern');
  } else if (Array.isArray(data)) {
    if (schema.minItems != null && data.length < schema.minItems) fail('minItems');
    if (schema.maxItems != null && data.length > schema.maxItems) fail('maxItems');
    if (schema.items) data.forEach((item, i) => walk(root, schema.items, item, `${path}[${i}]`, errors));
  } else if (typeOf(data) === 'object') {
    for (const key of schema.required ?? []) {
      if (!(key in data)) errors.push({ path: `${path}.${key}`, code: 'required' });
    }
    const props = schema.properties ?? {};
    for (const [key, value] of Object.entries(data)) {
      if (key in props) walk(root, props[key], value, `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push({ path: `${path}.${key}`, code: 'additionalProperties' });
    }
  }
}

/** @returns {{path:string, code:string}[]} empty when valid */
export function validate(schema, data) {
  const errors = [];
  walk(schema, schema, data, '$', errors);
  return errors;
}

export function validatePlan(data) {
  const errors = validate(PLAN_SCHEMA, data);
  return { ok: errors.length === 0, errors };
}

export function assertPlan(data) {
  const { ok, errors } = validatePlan(data);
  if (!ok) throw new SchemaError(errors);
  return data;
}
