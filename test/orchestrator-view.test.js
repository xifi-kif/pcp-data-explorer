import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrchestratorRows, matchesFlow } from '../src/data/orchestrator.js';
import { matchesOrchestratorViewFlow, filterOrchestratorViewGraph, filterSharedFlowGraph } from '../src/ui/orchestrator-view.js';

const row = (code, next, flow, extra = {}) => ({
  schedaCodice: code, schedaVersione: '1.0', schedaSuccessiva: next,
  flussoAppartenenza: flow, ...extra,
});

test('the original empty-flow presentation convention preserves the source and honors exclusions', () => {
  const graph = normalizeOrchestratorRows([
    row('A', 'B,C', null), row('B', 'STATO FINALE', '30'),
    row('C', 'STATO FINALE', '*,!30'),
  ]);
  const source = JSON.stringify(graph);
  const view = filterSharedFlowGraph(filterOrchestratorViewGraph(graph, { flow: '30' }), '30');
  assert.deepEqual(view.nodes.map(node => node.id), ['A', 'B', 'STATO FINALE']);
  assert.deepEqual(view.transitions.map(edge => [edge.source, edge.target]), [['A', 'B'], ['B', 'STATO FINALE']]);
  assert.equal(matchesFlow(null, '30'), false, 'The data parser must remain independent of the UI convention');
  assert.equal(matchesOrchestratorViewFlow(null, '30'), true);
  assert.equal(matchesOrchestratorViewFlow('*,!30', '30'), false);
  assert.equal(JSON.stringify(graph), source, 'View filtering must not alter raw ANAC records');
  assert.equal(view.nodes.find(node => node.id === 'A').versions[0].flow.expression, '');
});

test('empty-flow presentation does not combine old and current version transitions', () => {
  const graph = normalizeOrchestratorRows([
    row('RSU1', 'OLD', null, { dataFine: '2026-07-20' }),
    row('RSU1', 'NEW', null, { schedaVersione: '2.0', dataInizio: '2026-07-21' }),
    row('OLD', 'STATO FINALE', '*'), row('NEW', 'STATO FINALE', '*'),
  ]);
  const historical = filterOrchestratorViewGraph(graph, { flow: '110', date: '2026-07-20' });
  const current = filterOrchestratorViewGraph(graph, { flow: '110', date: '2026-07-21' });
  assert.deepEqual(historical.transitions.filter(edge => edge.source === 'RSU1').map(edge => edge.target), ['OLD']);
  assert.deepEqual(current.transitions.filter(edge => edge.source === 'RSU1').map(edge => edge.target), ['NEW']);
  assert.equal(graph.nodes.find(node => node.id === 'RSU1').versions.length, 2);
});

test('the presentation adapter does not invent memberships from ambiguous numeric cells', () => {
  const graph = normalizeOrchestratorRows([row('A', 'STATO FINALE', 120.112)]);
  assert.equal(matchesOrchestratorViewFlow(120.112, '120'), false);
  assert.equal(matchesOrchestratorViewFlow(120.112, '112'), false);
  assert.equal(filterOrchestratorViewGraph(graph, { flow: '120' }).nodes.length, 0);
  assert.equal(graph.diagnostics[0].raw, 120.112);
});
