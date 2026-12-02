import test from 'node:test';
import assert from 'node:assert/strict';
import { SchemaRegistry } from '../src/data/schemas.js';
import { flattenSchemaFields, matchingRules, schemaRowsToCsv } from '../src/ui/schema-view.js';

test('flat fields preserve JSONPaths, arrays and conditional required children', async () => {
  const path = 'docs/example.yaml';
  const document = { components: { schemas: {
    Root: { type: 'object', properties: {
      optional: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      entries: { type: 'array', items: { $ref: '#/components/schemas/Entry' } },
    } },
    Entry: { required: ['code'], properties: { code: { type: 'string' }, parent: { $ref: '#/components/schemas/Entry' } } },
  } } };
  const registry = new SchemaRegistry({ readText: async () => JSON.stringify(document) }, { parseYaml: JSON.parse });
  const root = await registry.resolve('#/components/schemas/Root', path);
  const { rows, warnings } = await flattenSchemaFields(registry, root.schema, root);
  assert.deepEqual(rows.map(row => row.jsonPath), ['$.optional', '$.optional.name', '$.entries', '$.entries[*].code', '$.entries[*].parent']);
  assert.equal(rows[1].required, true);
  assert.equal(rows[1].conditional, true);
  assert.equal(rows[3].required, true);
  assert.equal(rows[3].conditional, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ricorsivo/);
});

test('rule mapping uses explicit full paths and declared FEEL aliases', () => {
  const rules = [
    { id: 'one', inputs: [{ text: 'appalto.motivoUrgenza.codice = "2"' }] },
    { id: 'two', inputs: [{ text: 'every aggiudicazione in aggiudicazioni satisfies aggiudicazione.ccnl.codice != null' }] },
    { id: 'three', inputs: [{ text: 'descrizione = "appalto.altroCampo"' }] },
  ];
  assert.deepEqual(matchingRules(rules, '$.anacForm.appalto.motivoUrgenza').map(rule => rule.id), ['one']);
  assert.deepEqual(matchingRules(rules, '$.anacForm.aggiudicazioni[*].ccnl').map(rule => rule.id), ['two']);
  assert.deepEqual(matchingRules(rules, '$.anacForm.appalto.altroCampo'), []);
  assert.deepEqual(matchingRules(rules, '$.anacForm.lotti[*].codice'), []);
  assert.deepEqual(matchingRules(rules, '$.anacForm'), []);
});

test('CSV export quotes delimiters/newlines and neutralizes formula text', () => {
  const output = schemaRowsToCsv([{ jsonPath: '$.name', typeLabel: 'string', structure: 'valore',
    required: true, conditional: false, description: '=HYPERLINK("bad");\nsecond line', rules: [] }]);
  assert.ok(output.startsWith('\uFEFF'));
  assert.ok(output.includes('"\'=HYPERLINK(""bad"");\nsecond line"'));
  assert.ok(output.includes('"Sì";"No"'));
});
