import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, findSheet, groupSheets, normalizeCode, splitVersion } from '../src/data/catalog.js';

test('catalog retains both historical versions and joins descriptions by normalized code', () => {
  const tree = [
    { type: 'blob', path: 'docs/modello-dati/schede/modello-dati-schede-RSU1_v1.0.yaml' },
    { type: 'blob', path: 'docs/modello-dati/schede/modello-dati-schede-RSU1_v2.0.yaml' },
    { type: 'blob', path: 'docs/modello-dati/schede/modello-dati-schede-A1.29.yaml' },
    { type: 'blob', path: 'docs/modello-dati/schede/modello-dati-schede-dati-comuni.yaml' },
    { type: 'blob', path: 'docs/modello-dati/regole/RSU1_v2.0.dmn' },
    { type: 'blob', path: 'docs/modello-dati/regole/A1_29.dmn' },
    { type: 'blob', path: 'docs/modello-dati/tipologiche/CPV.json' },
    { type: 'tree', path: 'docs/modello-dati/schede/modello-dati-schede-not-a-file.yaml' },
  ];
  const result = buildCatalog(tree, [
    { codice: 'A1_29', descrizione: { it: 'Avviso di aggiudicazione' } },
    { codice: 'RSU1', descrizione: { it: 'Richiesta subappalto' } },
  ]);
  assert.equal(result.sheets.length, 3);
  assert.deepEqual(result.sheets.map(x => x.id), ['A1_29', 'RSU1_v1.0', 'RSU1_v2.0']);
  assert.equal(result.sheets[0].description, 'Avviso di aggiudicazione');
  assert.equal(result.sheets[0].rulePath, 'docs/modello-dati/regole/A1_29.dmn');
  assert.equal(result.sheets[1].rulePath, null);
  assert.equal(result.sheets[2].rulePath, 'docs/modello-dati/regole/RSU1_v2.0.dmn');
  assert.equal(result.typologies[0].id, 'CPV');
  assert.equal(findSheet(result.sheets, 'RSU1').version, '2.0');
  assert.equal(findSheet(result.sheets, 'RSU1_v1.0').version, '1.0');
  assert.equal(findSheet(result.sheets, 'A1.29').code, 'A1_29');
  assert.deepEqual(groupSheets(result.sheets).map(([name]) => name), ['A', 'RSU']);
});

test('catalog supports new source files even before the separate code list catches up', () => {
  const result = buildCatalog({ tree: [{ path: 'docs/modello-dati/schede/modello-dati-schede-AD99.yaml' }] }, []);
  assert.equal(result.sheets[0].description, 'Scheda AD99');
  assert.equal(result.sheets[0].hasCatalogDescription, false);
  assert.equal(result.sheets[0].family, 'AD');
  assert.deepEqual(splitVersion('A1.29_v2.10'), { code: 'A1_29', version: '2.10' });
  assert.equal(normalizeCode(' P1.15.2 '), 'P1_15_2');
  assert.equal(findSheet(result.sheets, 'MISSING'), null);
});

test('catalog rejects invalid upstream payloads rather than showing a misleading zero', () => {
  assert.throws(() => buildCatalog({ message: 'API rate limit exceeded' }), /non valido/);
  assert.throws(() => buildCatalog([], {}), /non valido/);
});
