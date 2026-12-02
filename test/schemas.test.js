import test from 'node:test';
import assert from 'node:assert/strict';
import { SchemaRegistry, referenceLocation, typologyFromSchema } from '../src/data/schemas.js';

function fixtureRegistry(documents) {
  const counts = new Map();
  const source = { async readText(path) {
    counts.set(path, (counts.get(path) || 0) + 1);
    if (!(path in documents)) throw new Error('Missing fixture ' + path);
    return JSON.stringify(documents[path]);
  } };
  return { registry: new SchemaRegistry(source, { parseYaml: JSON.parse }), counts };
}

test('allOf merges required fields and preserves the origin of inherited local refs', async () => {
  const commonPath = 'docs/modello-dati/schede/common.yaml';
  const sheetPath = 'docs/modello-dati/schede/sheet.yaml';
  const { registry, counts } = fixtureRegistry({
    [commonPath]: { components: { schemas: {
      Identifier: { type: 'string', pattern: '^[A-Z]+$' },
      Base: { type: 'object', required: ['id'], properties: {
        id: { $ref: '#/components/schemas/Identifier' }, optional: { type: 'boolean' },
      } },
    } } },
    [sheetPath]: { components: { schemas: { Sheet: {
      allOf: [{ $ref: 'common.yaml#/components/schemas/Base' }],
      type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 2 } },
    } } } },
  });
  const document = await registry.load(sheetPath);
  const rows = await registry.fields(document.components.schemas.Sheet, { path: sheetPath });
  assert.deepEqual(rows.map(row => [row.name, row.required]), [['id', true], ['optional', false], ['name', true]]);
  assert.equal(rows[0].type, 'string');
  assert.equal(rows[0].constraints.pattern, '^[A-Z]+$');
  assert.equal(rows[0].reference.path, commonPath);
  assert.equal(rows[2].constraints.minLength, 2);
  await Promise.all([registry.load(commonPath), registry.load(commonPath)]);
  assert.equal(counts.get(commonPath), 1);
});

test('recursive allOf references terminate and alternative required fields are not flattened', async () => {
  const path = 'docs/node.yaml';
  const { registry } = fixtureRegistry({ [path]: { components: { schemas: {
    Node: { allOf: [{ $ref: '#/components/schemas/Node' }], properties: { label: { type: 'string' } },
      oneOf: [{ required: ['choiceA'] }, { required: ['choiceB'] }] },
  } } } });
  const node = await registry.resolve('#/components/schemas/Node', path);
  const expanded = await registry.expand(node.schema, { path });
  assert.equal(expanded['x-explorer-cycle'], true);
  assert.equal(expanded.oneOf.length, 2);
  assert.equal(expanded.required, undefined);
  const rows = await registry.fields(node.schema, { path });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].required, false);
});

test('conjunctive duplicate fields retain all constraints and use the tighter numeric bound', async () => {
  const path = 'docs/allof.yaml';
  const { registry } = fixtureRegistry({ [path]: { components: { schemas: { S: {
    allOf: [
      { required: ['amount'], properties: { amount: { type: 'number', minimum: 0, maximum: 100 } } },
      { properties: { amount: { type: 'number', minimum: 5, maximum: 80 } } },
    ],
  } } } } });
  const { schema } = await registry.resolve('#/components/schemas/S', path);
  const rows = await registry.fields(schema, { path });
  assert.equal(rows[0].required, true);
  assert.equal(rows[0].constraints.minimum, 5);
  assert.equal(rows[0].constraints.maximum, 80);
  assert.equal(rows[0].schema.allOf.length, 2);
});

test('JSON Pointer escaping and external origin restrictions are respected', async () => {
  const path = 'docs/file.yaml';
  const { registry } = fixtureRegistry({ [path]: { components: { schemas: { 'A/B~C': { type: 'string' } } } } });
  const resolved = await registry.resolve('#/components/schemas/A~1B~0C', path);
  assert.equal(resolved.name, 'A/B~C');
  assert.equal(resolved.schema.type, 'string');
  assert.throws(() => referenceLocation('https://example.com/tracker.yaml#/x', path), /repository ANAC/);
  await assert.rejects(registry.resolve('#/components/schemas/Missing', path), /non trovato/);
  assert.equal(referenceLocation('../shared.yaml#/components/schemas/A', 'docs/schede/a.yaml').path, 'docs/shared.yaml');
});

test('typology mapping uses explicit source description rather than inferred enum casing', () => {
  assert.deepEqual(typologyFromSchema({ description: 'Motivo: [motivoUrgenza.json](https://raw.githubusercontent.com/anticorruzione/npa/main/docs/modello-dati/tipologiche/motivoUrgenza.json)' }), {
    name: 'motivoUrgenza', path: 'docs/modello-dati/tipologiche/motivoUrgenza.json',
  });
  assert.equal(typologyFromSchema({ description: 'No linked code list' }), null);
});

test('failed loads may be retried after a transient network failure', async () => {
  let attempts = 0;
  const registry = new SchemaRegistry({ async readText() {
    if (++attempts === 1) throw new Error('Temporary network error');
    return '{"components":{"schemas":{}}}';
  } }, { parseYaml: JSON.parse });
  await assert.rejects(registry.load('docs/test.yaml'));
  await registry.load('docs/test.yaml');
  assert.equal(attempts, 2);
});
