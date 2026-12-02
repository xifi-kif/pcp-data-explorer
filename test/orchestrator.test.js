import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  TERMINAL_CODE, excelDateToISO, parseFlowExpression, matchesFlow,
  normalizeOrchestratorRows, filterOrchestratorGraph,
} from '../src/data/orchestrator.js';

const row = (code, next, flow, extra = {}) => ({
  schedaCodice: code, schedaVersione: '1.0', schedaSuccessiva: next,
  flussoAppartenenza: flow, ...extra,
});

test('flow filtering respects explicit membership, wildcards, and exclusions', () => {
  assert.equal(matchesFlow('110, 111, 800', 110), true);
  assert.equal(matchesFlow('110, 111, 800', 11), false);
  assert.equal(matchesFlow('*, !50, !5, !60', '50'), false);
  assert.equal(matchesFlow('*, !50, !5, !60', 500), true);
  assert.equal(matchesFlow('50, !50', 50), false);
  assert.equal(matchesFlow('*,!115_2', '115_2'), false);
  assert.equal(matchesFlow('*,!115_2', '115'), true);
  assert.equal(matchesFlow(null, '110'), false);
  assert.equal(matchesFlow(null, null), true);
});

test('decimal-looking flow cells stay ambiguous instead of being split or truncated', () => {
  for (const raw of [120.112, 113.121, 114.119, '120.112']) {
    const parsed = parseFlowExpression(raw);
    assert.equal(parsed.raw, raw);
    assert.equal(parsed.invalid.length, 1);
    assert.deepEqual(parsed.include, []);
    for (const flow of [120, 112, 113, 121, 114, 119]) assert.equal(matchesFlow(parsed, flow), false);
  }
  const graph = normalizeOrchestratorRows([row('A', 'B', 120.112), row('B', null, '*')]);
  assert.equal(graph.diagnostics[0].code, 'ambiguous-flow');
  assert.equal(graph.diagnostics[0].raw, 120.112);
  assert.equal(graph.records[0].raw.flussoAppartenenza, 120.112);
});

test('successors are trimmed and deduplicated; forbidden successors are not edges', () => {
  const graph = normalizeOrchestratorRows([
    row('A', ' B, C,\n B ,!C', 110), row('B', TERMINAL_CODE, '*'), row('C', null, '*'),
  ]);
  assert.deepEqual(graph.transitions.map(x => [x.source, x.target]), [['A', 'B'], ['B', TERMINAL_CODE]]);
  assert.deepEqual(graph.records[0].excludedNextCodes, ['C']);
  assert.equal(graph.nodes.find(x => x.id === TERMINAL_CODE).kind, 'terminal');
  assert.equal(graph.nodes.filter(x => x.kind === 'scheda').length, 3);
});

test('all versions and validity intervals survive normalization', () => {
  const graph = normalizeOrchestratorRows([
    row('RSU1', 'OLD', '*', { schedaVersione: '1.0', dataInizio: '2023-10-25 00:00:00', dataFine: '2026-07-20 00:00:00' }),
    row('RSU1', 'NEW', '*', { schedaVersione: '2.0', dataInizio: '2026-07-21', dataFine: '2099-12-31' }),
    row('OLD', TERMINAL_CODE, '*'), row('NEW', TERMINAL_CODE, '*'),
  ]);
  const node = graph.nodes.find(x => x.id === 'RSU1');
  assert.equal(node.versions.length, 2);
  assert.equal(node.versions[0].validTo, '2026-07-20');
  assert.equal(node.versions[1].validFrom, '2026-07-21');
  assert.deepEqual(graph.transitions.filter(x => x.source === 'RSU1').map(x => x.versions[0].sourceVersion), ['1.0', '2.0']);
  const old = filterOrchestratorGraph(graph, { date: '2026-07-20', flow: '110' });
  const current = filterOrchestratorGraph(graph, { date: '2026-07-21', flow: '110' });
  assert.deepEqual(old.nodes.find(x => x.id === 'RSU1').versions.map(x => x.version), ['1.0']);
  assert.deepEqual(current.nodes.find(x => x.id === 'RSU1').versions.map(x => x.version), ['2.0']);
  assert.deepEqual(old.transitions.filter(x => x.source === 'RSU1').map(x => x.target), ['OLD']);
  assert.deepEqual(current.transitions.filter(x => x.source === 'RSU1').map(x => x.target), ['NEW']);
  assert.equal(node.versions.length, 2, 'filtering must not mutate the source graph');
});

test('duplicate versions remain distinct records, and self loops stay visible', () => {
  const graph = normalizeOrchestratorRows([row('A', 'A', '*'), row('A', 'A', '*')]);
  assert.equal(graph.nodes[0].versions.length, 2);
  assert.notEqual(graph.records[0].id, graph.records[1].id);
  assert.equal(graph.transitions.length, 1);
  assert.equal(graph.transitions[0].versions.length, 2);
});

test('a selected flow removes excluded target nodes and dangling transitions', () => {
  const graph = normalizeOrchestratorRows([
    row('A', 'B,C', 50), row('B', TERMINAL_CODE, '*,!50'), row('C', TERMINAL_CODE, '*'),
  ]);
  const filtered = filterOrchestratorGraph(graph, { flow: 50 });
  assert.deepEqual(filtered.nodes.map(x => x.id), ['A', 'C', TERMINAL_CODE]);
  assert.deepEqual(filtered.transitions.map(x => [x.source, x.target]), [['A', 'C'], ['C', TERMINAL_CODE]]);
});

test('edges between disjoint validity intervals are excluded from filtered views', () => {
  const graph = normalizeOrchestratorRows([
    row('A', 'B', '*', { dataFine: '2025-01-01' }),
    row('B', TERMINAL_CODE, '*', { dataInizio: '2025-01-02' }),
  ]);
  assert.equal(graph.transitions.length, 2);
  assert.equal(filterOrchestratorGraph(graph).transitions.some(x => x.source === 'A'), false);
});

test('unknown successor codes are preserved as diagnostic nodes', () => {
  const graph = normalizeOrchestratorRows([row('A', 'MISSING', '*')]);
  assert.equal(graph.nodes.find(x => x.id === 'MISSING').kind, 'missing');
  assert.equal(graph.diagnostics[0].code, 'missing-successor');
  assert.equal(filterOrchestratorGraph(graph, { flow: 110 }).transitions.length, 1);
});

test('invalid dates produce diagnostics and never become valid dated versions', () => {
  const graph = normalizeOrchestratorRows([row('A', TERMINAL_CODE, '*', { dataInizio: '2026-02-30' })]);
  assert.equal(graph.diagnostics[0].code, 'invalid-date');
  assert.equal(filterOrchestratorGraph(graph, { date: '2026-12-02' }).nodes.length, 0);
  assert.throws(() => filterOrchestratorGraph(graph, { date: 'not a date' }), RangeError);
});

test('Excel date conversion handles both epochs and rejects the fictitious leap day', () => {
  assert.equal(excelDateToISO(1), '1900-01-01');
  assert.equal(excelDateToISO(59), '1900-02-28');
  assert.equal(excelDateToISO(60), null);
  assert.equal(excelDateToISO(61), '1900-03-01');
  assert.equal(excelDateToISO(0, true), '1904-01-01');
  assert.equal(excelDateToISO(45224), '2023-10-25');
});

test('optional official workbook rows preserve historical RSU1 and ambiguous flows', {
  skip: !process.env.PCP_ORCHESTRATOR_ROWS_FIXTURE,
}, async () => {
  const fixture = JSON.parse(await readFile(process.env.PCP_ORCHESTRATOR_ROWS_FIXTURE, 'utf8'));
  const graph = normalizeOrchestratorRows(fixture);
  assert.equal(graph.records.length, 151);
  assert.equal(graph.nodes.filter(node => node.kind === 'scheda').length, 150);
  assert.deepEqual(graph.nodes.find(node => node.id === 'RSU1').versions.map(v => v.version), ['1.0', '2.0']);
  const ambiguous = graph.diagnostics.filter(d => d.code === 'ambiguous-flow');
  assert.deepEqual(ambiguous.map(d => Number(d.raw)).sort(), [113.121, 114.119, 120.112]);
  const current = filterOrchestratorGraph(graph, { date: '2026-12-02' });
  assert.deepEqual(current.nodes.find(node => node.id === 'RSU1').versions.map(v => v.version), ['2.0']);
});
