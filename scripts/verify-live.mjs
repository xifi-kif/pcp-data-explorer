#!/usr/bin/env node
/**
 * Integration smoke check for the official ANAC data and the application parsers.
 * Usage: node scripts/verify-live.mjs [--fixtures /path/to/fixtures]
 *
 * Live mode selects one immutable ANAC commit and only reads the tree, catalog,
 * common/typological schemas, AD3, AD3 rules, error catalog and chronology XLSX.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import yaml from 'js-yaml';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { AnacSource, ANAC_PATHS, normalizeSourcePath } from '../src/data/source.js';
import { buildCatalog, findSheet } from '../src/data/catalog.js';
import { SchemaRegistry, schemaType, typologyFromSchema } from '../src/data/schemas.js';
import { parseDmn } from '../src/data/dmn.js';
import { parseOrchestratorXlsx, filterOrchestratorGraph } from '../src/data/orchestrator.js';

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log('Usage: node scripts/verify-live.mjs [--fixtures <directory>]');
  process.exit(0);
}
if (args.length && (args.length !== 2 || args[0] !== '--fixtures' || !args[1])) {
  console.error('Usage: node scripts/verify-live.mjs [--fixtures <directory>]');
  process.exit(2);
}

class FixtureSource {
  constructor(directory) {
    this.directory = resolve(directory);
    this.commit = null; // A saved tree SHA is not a commit SHA.
    this.reads = new Set();
  }

  async initialize() {
    const listing = JSON.parse(await readFile(resolve(this.directory, 'tree.json'), 'utf8'));
    assert.ok(Array.isArray(listing.tree), 'Fixture tree.json must contain a GitHub tree.');
    assert.notEqual(listing.truncated, true, 'An incomplete tree must not be used.');
    return { tree: listing.tree, treeSha: listing.sha, commit: null };
  }

  async readBytes(path) {
    const normalized = normalizeSourcePath(path);
    this.reads.add(normalized);
    // Fixture basenames match the eight selected official documents; no network.
    const buffer = await readFile(resolve(this.directory, basename(normalized)));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async readText(path) { return new TextDecoder().decode(await this.readBytes(path)); }
  async readJSON(path) { return JSON.parse(await this.readText(path)); }
}

function assertOpenApi(document, label) {
  assert.ok(/^3\./.test(document.openapi || ''), `${label}: an OpenAPI 3 document is required.`);
  assert.ok(document.components?.schemas && Object.keys(document.components.schemas).length,
    `${label}: schemas must be present.`);
}

function assertCodeList(rows, label) {
  assert.ok(Array.isArray(rows) && rows.length, `${label}: a nonempty JSON list is required.`);
  assert.ok(rows.every(row => typeof row.codice === 'string' && row.codice.trim()),
    `${label}: every record must retain a nonempty code.`);
  assert.ok(rows.some(row => typeof row.descrizione?.it === 'string' && row.descrizione.it),
    `${label}: Italian descriptions must be available.`);
}

async function main() {
  const fixtureDirectory = args[0] === '--fixtures' ? args[1] : null;
  const source = fixtureDirectory ? new FixtureSource(fixtureDirectory) : new AnacSource();
  const snapshot = await source.initialize({ refresh: true });
  if (!fixtureDirectory) {
    assert.match(snapshot.commit, /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i,
      'Live reads must use an immutable commit.');
    assert.equal(snapshot.stale, false, 'A stale fallback must not pass the live check.');
  }
  const [codeList, errorList] = await Promise.all([
    source.readJSON(ANAC_PATHS.catalog), source.readJSON(ANAC_PATHS.errors),
  ]);
  assertCodeList(codeList, 'Catalog');
  assertCodeList(errorList, 'Errors');
  const catalog = buildCatalog(snapshot.tree, codeList);
  const ids = new Set(catalog.sheets.map(sheet => sheet.id));
  assert.ok(catalog.sheets.length, 'At least one sheet must be found in the repository.');
  assert.equal(ids.size, catalog.sheets.length, 'Sheet IDs must uniquely identify every file and version.');
  assert.equal(new Set(catalog.sheets.map(sheet => sheet.path)).size, catalog.sheets.length,
    'No sheet file may appear twice.');
  const sheetFiles = snapshot.tree.filter(entry => entry.type === 'blob'
    && /^docs\/modello-dati\/schede\/modello-dati-schede-.+\.ya?ml$/i.test(entry.path)
    && entry.path !== ANAC_PATHS.common);
  assert.equal(catalog.sheets.length, sheetFiles.length, 'No sheet file, including historical versions, may be lost.');
  for (const sheet of catalog.sheets.filter(item => item.version)) {
    assert.ok(sheet.id.endsWith(`_v${sheet.version}`), `Version missing from ID ${sheet.id}.`);
    assert.ok(sheet.fileName.includes(`_v${sheet.version}.`), `Version disagrees with filename ${sheet.fileName}.`);
  }
  const ad3 = findSheet(catalog.sheets, 'AD3');
  assert.ok(ad3?.path, 'The sample sheet AD3 must exist.');
  assert.ok(ad3.rulePath, 'The AD3 rules must be linked from the live tree.');
  assert.ok(catalog.typologies.some(item => item.id === 'errori'), 'The error typology must be discoverable.');

  const registry = new SchemaRegistry(source, { parseYaml: value => yaml.load(value) });
  const [ad3Document, commonDocument, typologyDocument, ruleXml, workbook] = await Promise.all([
    registry.load(ad3.path), registry.load(ANAC_PATHS.common), registry.load(ANAC_PATHS.typologySchema),
    source.readText(ad3.rulePath), source.readBytes(ANAC_PATHS.orchestrator),
  ]);
  assertOpenApi(ad3Document, 'AD3');
  assertOpenApi(commonDocument, 'Common model');
  assertOpenApi(typologyDocument, 'Typological model');
  const schemas = ad3Document.components.schemas;
  assert.ok(schemas.SchedaAD3Type, 'AD3 root schema must be discoverable.');
  const rootFields = await registry.fields(schemas.SchedaAD3Type, { path: ad3.path });
  const anacForm = rootFields.find(field => field.name === 'anacForm');
  const espd = rootFields.find(field => field.name === 'espd');
  assert.equal(anacForm?.required, true, 'AD3.anacForm must preserve its required flag.');
  assert.equal(anacForm.type, 'object', 'Local references must resolve to the form object.');
  assert.equal(espd?.required, false, 'AD3.espd must remain optional.');
  assert.equal(espd.type, 'string', 'The external common ESPD type must resolve to string.');
  assert.equal(espd.reference?.path, ANAC_PATHS.common, 'The common schema source path must be preserved.');
  const formFields = await registry.fields(anacForm.schema, { path: ad3.path });
  for (const name of ['appalto', 'aggiudicazioni', 'stazioniAppaltanti']) {
    assert.equal(formFields.find(field => field.name === name)?.required, true,
      `The allOf projection must preserve required field ${name}.`);
  }
  assert.equal(formFields.find(field => field.name === 'aggiudicazioni').type, 'array');
  const appalto = formFields.find(field => field.name === 'appalto');
  const appaltoFields = await registry.fields(appalto.schema, { path: ad3.path });
  const urgency = appaltoFields.find(field => field.name === 'motivoUrgenza');
  assert.equal(urgency?.type, 'object', 'ANAC Enum wrappers are typed objects, not guessed string enums.');
  assert.equal(typologyFromSchema(urgency.schema)?.name, 'motivoUrgenza',
    'The explicitly linked typological list must be retained.');
  const enumFields = await registry.fields(urgency.schema, { path: ANAC_PATHS.common });
  for (const name of ['idTipologica', 'codice']) {
    const field = enumFields.find(item => item.name === name);
    assert.equal(field?.required, true, `Typological field ${name} must remain required.`);
    assert.equal(field.type, 'string', `Typological field ${name} must resolve to string.`);
  }
  assert.equal(schemaType(await registry.expand(urgency.schema, { path: ANAC_PATHS.common })), 'object');

  const dmn = parseDmn(ruleXml, DOMParser);
  assert.ok(dmn.decisions.length && dmn.tables.length && dmn.rules.length, 'AD3 DMN must contain decision rules.');
  const reg7 = dmn.rules.find(rule => rule.errorCodes.includes('REG7'));
  assert.ok(reg7, 'Double-encoded ANAC output must resolve error code REG7.');
  assert.ok(reg7.inputs.some(input => input.text.includes('appalto.motivoUrgenza')),
    'The original FEEL condition must remain readable.');
  assert.ok(reg7.outputs.some(output => output.value?.idTipologica === 'errori' && output.value.codice === 'REG7'),
    'The structured error reference must be decoded.');
  assert.ok(errorList.some(error => error.codice === 'REG7'), 'REG7 must match the error catalog.');
  assert.ok(dmn.rules.every(rule => Array.isArray(rule.inputs) && Array.isArray(rule.outputs)),
    'Every rule must preserve its input/output columns.');

  const graph = await parseOrchestratorXlsx(workbook, { unzip: JSZip, DOMParser });
  assert.ok(graph.rows.length && graph.records.length && graph.nodes.length, 'The chronology workbook must produce records and nodes.');
  assert.equal(graph.records.length, graph.rows.length, 'Every workbook record must be retained.');
  const ad3Node = graph.nodes.find(node => node.code === 'AD3');
  assert.ok(ad3Node?.versions.length, 'The graph must contain AD3 and its source versions.');
  assert.equal(graph.nodes.reduce((sum, node) => sum + node.versions.length, 0), graph.records.length,
    'Graph node grouping must not drop historical versions.');
  const recordById = new Map(graph.records.map(record => [record.id, record]));
  assert.equal(recordById.size, graph.records.length, 'Source-version IDs must be unique.');
  assert.ok(graph.records.every(record => Number.isInteger(record.sourceRow) && record.raw?.schedaCodice),
    'Source row numbers and original cells must remain available.');
  for (const edge of graph.transitions) {
    assert.ok(edge.versions.length, `Transition ${edge.id} must cite its workbook rows.`);
    for (const version of edge.versions) {
      const record = recordById.get(version.sourceVersionId);
      assert.ok(record && record.code === edge.source && record.nextCodes.includes(edge.target),
        `Transition ${edge.id} must correspond to an actual source record.`);
    }
  }
  assert.ok(graph.flows.length, 'At least one procedural flow must be discoverable.');
  const flow = graph.flows[0];
  const filtered = filterOrchestratorGraph(graph, { flow });
  assert.ok(filtered.nodes.every(node => graph.nodes.some(original => original.id === node.id)),
    'Flow filtering must not invent graph nodes.');

  console.log(JSON.stringify({
    ok: true,
    mode: fixtureDirectory ? 'fixtures' : 'live',
    commit: snapshot.commit,
    treeSha: snapshot.treeSha,
    counts: {
      sheets: catalog.sheets.length,
      versionedSheets: catalog.sheets.filter(sheet => sheet.version).length,
      commonSchemas: Object.keys(commonDocument.components.schemas).length,
      typologySchemas: Object.keys(typologyDocument.components.schemas).length,
      typologicalLists: catalog.typologies.length,
      errorMessages: errorList.length,
      ad3Schemas: Object.keys(schemas).length,
      ad3Rules: dmn.rules.length,
      chronologyRecords: graph.records.length,
      graphNodes: graph.nodes.length,
      graphTransitions: graph.transitions.length,
      flows: graph.flows.length,
      sourceDiagnostics: graph.diagnostics.length,
    },
  }, null, 2));
}

main().catch(error => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exitCode = 1;
});
