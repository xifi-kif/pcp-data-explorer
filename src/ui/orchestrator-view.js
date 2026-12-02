import { filterOrchestratorGraph, matchesFlow } from '../data/orchestrator.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PHASES = [
  { key: 'pianificazione', label: 'Pianificazione', fill: '#d9e3e9', color: '#1976c9', border: '#85accf' },
  { key: 'pubblicazione', label: 'Pubblicazione', fill: '#ede3d0', color: '#bd7c00', border: '#ceac72' },
  { key: 'affidamento', label: 'Affidamento', fill: '#d5e6dc', color: '#00875b', border: '#75b89f' },
  { key: 'aggiudicazione', label: 'Aggiudicazione', fill: '#f1dbd7', color: '#d52a31', border: '#de8d8d' },
  { key: 'esecuzione', label: 'Esecuzione', fill: '#e5dee8', color: '#7b38cc', border: '#b19acc' },
];
const NODE_WIDTH = 194;
const NODE_HEIGHT = 68;
const ROW_GAP = 86;
const COLUMN_GAP = 246;
let instance = 0;

const compareCode = (a, b) => a.code.localeCompare(b.code, 'it', { numeric: true });
const clip = (value, limit) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** A declared successor is drawable only if source and target share a flow. */
export function filterSharedFlowGraph(graph, flow = null) {
  const candidates = (flow == null || flow === '' || flow === '*' ? graph.flows : [flow])
    .map(String).filter(value => /^\d+(?:_\d+)*$/.test(value));
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const transitions = [];
  for (const edge of graph.transitions) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) continue;
    // A terminal marker describes an end state, not another scheda with its own membership.
    if (target.kind === 'terminal') {
      transitions.push(edge);
      continue;
    }
    if (source.kind !== 'scheda' || target.kind !== 'scheda') continue;
    const versions = edge.versions.filter(version => target.versions.some(targetVersion =>
      candidates.some(id => matchesFlow(version.flow, id) && matchesFlow(targetVersion.flow, id))));
    if (versions.length) transitions.push({ ...edge, versions });
  }
  return { ...graph, transitions };
}

function phaseFor(node) {
  return PHASES.find(phase => (node.phase || '').toLocaleLowerCase('it').includes(phase.key))
    || { key: 'altro', label: node.kind === 'terminal' ? 'Fine del flusso' : 'Altre schede', fill: '#e7e8e8', color: '#58666d', border: '#adb7bc' };
}

function neighbors(graph, code) {
  const previous = new Set();
  const next = new Set();
  for (const edge of graph.transitions) {
    if (edge.target === code && edge.source !== code) previous.add(edge.source);
    if (edge.source === code && edge.target !== code) next.add(edge.target);
  }
  return { previous, next, all: new Set([code, ...previous, ...next]) };
}

function layout(graph, focusCode, referenceDetail = false) {
  const positions = new Map();
  const headers = [];
  let height = 180;
  let width = 0;
  if (focusCode && referenceDetail) {
    const related = neighbors(graph, focusCode);
    const previous = graph.nodes.filter(node => related.previous.has(node.id));
    const next = graph.nodes.filter(node => related.next.has(node.id) && !related.previous.has(node.id));
    const center = graph.nodes.find(node => node.id === focusCode);
    const lanes = [previous, center ? [center] : [], next].filter(lane => lane.length);
    const rows = Math.max(...lanes.map(lane => lane.length), 1);
    lanes.forEach((lane, column) => lane.forEach((node, index) => {
      positions.set(node.id, {
        x: column * 356,
        y: ((rows - lane.length) / 2 + index) * 140,
        both: related.previous.has(node.id) && related.next.has(node.id),
      });
    }));
    return { positions, headers, width: Math.max(240, (lanes.length - 1) * 356 + 240), height: (rows - 1) * 140 + 100 };
  }
  if (focusCode) {
    const related = neighbors(graph, focusCode);
    const previous = graph.nodes.filter(node => related.previous.has(node.id)).sort(compareCode);
    const next = graph.nodes.filter(node => related.next.has(node.id) && !related.previous.has(node.id)).sort(compareCode);
    const center = graph.nodes.find(node => node.id === focusCode);
    const rows = Math.max(previous.length, next.length, 1);
    height = 94 + rows * ROW_GAP;
    const lanes = [previous, center ? [center] : [], next];
    for (let column = 0; column < lanes.length; column++) {
      const x = 26 + column * (COLUMN_GAP + 60);
      const label = ['Precedenti', 'Scheda selezionata', 'Successive'][column];
      headers.push({ x, y: 29, label, count: lanes[column].length, color: '#607979' });
      lanes[column].forEach((node, index) => {
        const y = column === 1 ? 58 + ((rows - 1) * ROW_GAP) / 2 : 58 + index * ROW_GAP;
        positions.set(node.id, { x, y, both: related.previous.has(node.id) && related.next.has(node.id) });
      });
    }
    width = 2 * (COLUMN_GAP + 60) + NODE_WIDTH + 52;
  } else {
    const groups = PHASES.map(phase => ({ ...phase, nodes: [] }));
    const other = { key: 'altro', label: 'Altre schede', color: '#657979', nodes: [] };
    for (const node of graph.nodes) {
      const phase = phaseFor(node);
      const group = node.kind === 'terminal' ? groups.at(-1) : groups.find(item => item.key === phase.key) || other;
      group.nodes.push(node);
    }
    const columns = [...groups, other].filter(group => group.nodes.length);
    columns.forEach((group, column) => {
      group.nodes.sort(compareCode);
      const x = 26 + column * COLUMN_GAP;
      headers.push({ x, y: 29, label: group.label, count: group.nodes.length, color: group.color });
      group.nodes.forEach((node, index) => positions.set(node.id, { x, y: 58 + index * ROW_GAP }));
      height = Math.max(height, 94 + group.nodes.length * ROW_GAP);
    });
    width = Math.max(COLUMN_GAP, columns.length * COLUMN_GAP);
  }
  return { positions, headers, width, height };
}

function pathFor(source, target, selfLoop, nodeWidth = NODE_WIDTH, nodeHeight = NODE_HEIGHT) {
  const sy = source.y + nodeHeight / 2;
  const ty = target.y + nodeHeight / 2;
  if (selfLoop) {
    const x = source.x + nodeWidth;
    return `M${x},${sy - 13} C${x + 65},${sy - 57} ${x + 65},${sy + 57} ${x},${sy + 13}`;
  }
  const forward = target.x > source.x;
  const sameColumn = target.x === source.x;
  const sx = source.x + (forward || sameColumn ? nodeWidth : 0);
  const tx = target.x + (forward ? 0 : nodeWidth);
  const offset = sameColumn ? Math.min(90, 38 + Math.abs(ty - sy) * 0.06) : Math.max(34, Math.abs(tx - sx) * 0.45);
  const c1 = sx + (forward || sameColumn ? offset : -offset);
  const c2 = tx + (forward ? -offset : offset);
  return `M${sx},${sy} C${c1},${sy} ${c2},${ty} ${tx},${ty}`;
}

/**
 * Render a runtime-loaded orchestrator. Returns an idempotent cleanup function.
 * focusCode gives a neighborhood view; its flow picker opens a full-flow dialog.
 */
function renderGraphView(container, {
  graph,
  focusCode = null,
  flow = null,
  onSheet = () => {},
  onClose = null,
  highlightCodes = [],
  flowLocked = false,
  referenceDetail = false,
} = {}) {
  if (!container || !graph) throw new TypeError('Contenitore e dati dell’orchestratore sono necessari.');
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis;
  const id = `pcp-graph-${++instance}`;
  const state = { flow: flow == null ? null : String(flow), query: '', zoom: 1, x: 24, y: 24, dragging: null };
  const selectedDate = localToday();
  const highlighted = new Set(highlightCodes);
  let disposed = false;
  let displayed = null;
  let geometry = null;
  let focused = focusCode;
  let modalCleanup = null;
  let frame = null;
  const el = (name, className = '', content = '') => {
    const element = doc.createElement(name);
    if (className) element.className = className;
    if (content) element.textContent = content;
    return element;
  };
  const svgElement = (name, attributes = {}, content = '') => {
    const element = doc.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    if (content) element.textContent = content;
    return element;
  };
  const button = (label, action, className = 'button') => {
    const element = el('button', className, label);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };

  const shell = el('section', `pcp-orchestrator graph-shell${referenceDetail ? ' reference-detail' : ''}`);
  shell.setAttribute('aria-label', focusCode ? `Flusso, dettaglio della scheda ${focusCode}` : 'Orchestratore delle schede PCP');
  const style = el('style');
  style.textContent = `
    .pcp-orchestrator{min-width:0;background:#fff;position:relative}
    .pcp-orchestrator .graph-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px;border-bottom:1px solid #e1e9e9}
    .pcp-orchestrator .graph-toolbar .search-input{min-width:170px;max-width:310px;flex:1}
    .pcp-orchestrator .graph-toolbar .select-input{max-width:200px}
    .pcp-orchestrator .graph-toolbar button{white-space:nowrap}
    .pcp-orchestrator .graph-zoom-value{font-size:12px;color:#527071;min-width:42px;text-align:center}
    .pcp-orchestrator .graph-status{padding:9px 14px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:12px;color:#607979;border-top:1px solid #e1e9e9}
    .pcp-orchestrator .graph-canvas{display:block;width:100%;height:590px;touch-action:none;cursor:grab;background:#f9fbfb;border:0}
    .pcp-orchestrator .graph-canvas.is-dragging{cursor:grabbing}
    .pcp-orchestrator .graph-node[role=button]{cursor:pointer;outline:none}
    .pcp-orchestrator .graph-node[role=button]:hover rect,.pcp-orchestrator .graph-node[role=button]:focus rect{stroke:#007f7a;stroke-width:2.5;filter:drop-shadow(0 2px 3px #164c4c22)}
    .pcp-orchestrator .graph-empty{position:absolute;inset:150px 20px auto;text-align:center;pointer-events:none;color:#607979;padding:18px;background:#ffffffed;border:1px solid #e1e9e9;border-radius:8px}
    .pcp-orchestrator .graph-legend{display:flex;gap:13px;flex-wrap:wrap;padding:10px 14px;font-size:11px;color:#607979}
    .pcp-orchestrator .graph-legend span{display:inline-flex;align-items:center;gap:5px}
    .pcp-orchestrator .graph-legend i{width:7px;height:7px;border-radius:50%;display:inline-block}
    .pcp-orchestrator .graph-diagnostics{margin:8px 14px 14px;color:#75632a;font-size:12px}
    .pcp-orchestrator .graph-diagnostics summary{cursor:pointer}
    .pcp-flow-dialog{box-sizing:border-box;width:min(1440px,96vw);max-width:96vw;max-height:94vh;padding:0;border:1px solid #c9dada;border-radius:12px;background:#fff;color:#203b3d;box-shadow:0 18px 80px #173a3e44}
    .pcp-flow-dialog::backdrop{background:#122c386b}
    .pcp-flow-dialog .graph-dialog-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 18px;border-bottom:1px solid #dfe9e8}
    .pcp-flow-dialog .graph-dialog-heading h2{margin:0;font-size:18px}
    .pcp-flow-dialog .graph-canvas{height:min(590px,62vh)}
    .pcp-orchestrator.reference-detail{background:#fefdfb;border:0;border-radius:0;overflow:hidden;margin:0}
    .pcp-orchestrator.reference-detail .graph-canvas{height:486px;background:#fefdfb}
    .pcp-orchestrator.reference-detail .graph-toolbar,.pcp-orchestrator.reference-detail .graph-status,.pcp-orchestrator.reference-detail .graph-legend,.pcp-orchestrator.reference-detail .graph-diagnostics{display:none}
    .pcp-orchestrator.reference-detail .graph-code{font-family:'JetBrains Mono',ui-monospace,monospace}
    .pcp-orchestrator .graph-controls{position:absolute;left:14px;bottom:11px;display:flex;flex-direction:column;background:#fff;box-shadow:0 0 3px #162c2e20}
    .pcp-orchestrator .graph-controls button{display:grid;place-items:center;width:28px;height:28px;min-height:28px;border:1px solid #e8e8e5;border-radius:0;padding:0;background:#fff;color:#233c43;line-height:1;font-size:19px;cursor:pointer}
    .pcp-orchestrator .graph-controls button+button{border-top:0}
    .pcp-orchestrator .graph-controls button:hover{background:#f4f5f2}
    .pcp-orchestrator .graph-controls .graph-zoom-value{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    @media(max-width:600px){.pcp-orchestrator .graph-canvas{height:470px}.pcp-orchestrator .graph-toolbar .search-input{max-width:none;flex-basis:100%}.pcp-orchestrator .graph-status .graph-pan-hint{display:none}}
  `;
  shell.append(style);
  const toolbar = el('div', 'toolbar graph-toolbar');
  const search = el('input', 'search-input');
  search.type = 'search';
  search.placeholder = focusCode ? 'Cerca tra le schede collegate…' : 'Cerca codice o descrizione…';
  search.setAttribute('aria-label', 'Cerca una scheda nel grafo');
  const flowSelect = el('select', 'select-input');
  flowSelect.setAttribute('aria-label', 'Filtra per flusso');
  const allOption = el('option', '', 'Tutti i flussi');
  allOption.value = '';
  flowSelect.append(allOption);
  for (const code of graph.flows) {
    const option = el('option', '', `Flusso ${code}`);
    option.value = String(code);
    flowSelect.append(option);
  }
  flowSelect.value = state.flow || '';
  flowSelect.disabled = flowLocked;
  const zoomValue = el('span', 'graph-zoom-value', '100%');
  zoomValue.setAttribute('aria-live', 'off');
  const zoomOut = button('−', () => zoomBy(1 / 1.25));
  zoomOut.setAttribute('aria-label', 'Riduci ingrandimento');
  const zoomIn = button('+', () => zoomBy(1.25));
  zoomIn.setAttribute('aria-label', 'Aumenta ingrandimento');
  const fitButton = button('Adatta', () => fit(true));
  fitButton.title = 'Mostra tutto il grafo';
  toolbar.append(search, flowSelect, zoomOut, zoomValue, zoomIn, fitButton);
  let fullFlowButton;
  if (focusCode) {
    fullFlowButton = button('Apri flusso completo', () => openFlowDialog(), 'button primary');
    fullFlowButton.disabled = !state.flow;
    toolbar.append(fullFlowButton);
  }
  if (typeof onClose === 'function') {
    const close = button('Chiudi', onClose);
    close.setAttribute('aria-label', 'Chiudi il dettaglio del flusso');
    close.style.marginInlineStart = 'auto';
    toolbar.append(close);
  }
  shell.append(toolbar);
  const svg = svgElement('svg', { class: 'graph-canvas', role: 'group', 'aria-label': 'Grafo navigabile delle schede e delle transizioni' });
  const definitions = svgElement('defs');
  const pattern = svgElement('pattern', { id: `${id}-grid`, width: referenceDetail ? 35.5 : 18, height: referenceDetail ? 35.5 : 18, patternUnits: 'userSpaceOnUse', x: referenceDetail ? 26 : 0, y: referenceDetail ? 8 : 0 });
  pattern.append(svgElement('circle', { cx: 1, cy: 1, r: referenceDetail ? 0.7 : 0.75, fill: referenceDetail ? '#b5b3c1' : '#d8e5e4' }));
  definitions.append(pattern);
  for (const [name, color] of [['arrow', '#95b3b3'], ['arrow-active', '#13837d']]) {
    const marker = svgElement('marker', { id: `${id}-${name}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' });
    marker.append(svgElement('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: color }));
    definitions.append(marker);
  }
  svg.append(definitions, svgElement('rect', { width: '100%', height: '100%', fill: `url(#${id}-grid)` }));
  const viewport = svgElement('g');
  svg.append(viewport);
  shell.append(svg);
  if (referenceDetail) {
    const controls = el('div', 'graph-controls');
    controls.setAttribute('aria-label', 'Controlli del grafo');
    fitButton.textContent = '⤢';
    fitButton.setAttribute('aria-label', 'Adatta');
    controls.append(zoomIn, zoomOut, fitButton, zoomValue);
    shell.append(controls);
  }
  const empty = el('div', 'graph-empty');
  empty.hidden = true;
  empty.setAttribute('role', 'status');
  shell.append(empty);
  const status = el('div', 'graph-status');
  const counts = el('span');
  counts.setAttribute('aria-live', 'polite');
  const hint = el('span', 'graph-pan-hint', 'Trascina per spostare · Ctrl/⌘ + rotella per ingrandire');
  status.append(counts, hint);
  shell.append(status);
  const legend = el('div', 'graph-legend');
  for (const phase of PHASES) {
    const item = el('span');
    const dot = el('i');
    dot.style.backgroundColor = phase.color;
    item.append(dot, doc.createTextNode(phase.label));
    legend.append(item);
  }
  shell.append(legend);
  const ambiguities = graph.diagnostics.filter(item => item.code === 'ambiguous-flow');
  if (ambiguities.length) {
    const details = el('details', 'graph-diagnostics');
    details.append(el('summary', '', `${ambiguities.length} valori di flusso richiedono verifica nella fonte ANAC`));
    const list = el('ul');
    for (const item of ambiguities) list.append(el('li', '', `${item.scheda}: “${item.raw}” (riga ${item.row}). Il valore originale è conservato; non è usato come identificativo di flusso.`));
    details.append(list);
    shell.append(details);
  }
  container.append(shell);

  function transform() {
    viewport.setAttribute('transform', `translate(${state.x} ${state.y}) scale(${state.zoom})`);
    zoomValue.textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function zoomBy(factor, point = null) {
    const bounds = svg.getBoundingClientRect();
    const center = point || { x: bounds.width / 2, y: bounds.height / 2 };
    const zoom = Math.min(3, Math.max(0.08, state.zoom * factor));
    const ratio = zoom / state.zoom;
    state.x = center.x - (center.x - state.x) * ratio;
    state.y = center.y - (center.y - state.y) * ratio;
    state.zoom = zoom;
    transform();
  }

  function fit(all = false) {
    if (!geometry || disposed) return;
    const bounds = svg.getBoundingClientRect();
    const width = bounds.width || 960;
    const height = bounds.height || 590;
    state.zoom = referenceDetail
      ? Math.max(0.08, Math.min(2, (width - 88) / geometry.width, (height - 88) / geometry.height))
      : Math.max(0.08, Math.min(1.1, (width - 36) / geometry.width, all ? (height - 36) / geometry.height : 1));
    state.x = (width - geometry.width * state.zoom) / 2;
    const focalPosition = focused && geometry.positions.get(focused);
    state.y = all || referenceDetail ? (height - geometry.height * state.zoom) / 2 : focalPosition
      ? height / 2 - (focalPosition.y + NODE_HEIGHT / 2) * state.zoom : 10;
    transform();
  }

  function draw() {
    if (disposed) return;
    const dateFiltered = filterOrchestratorGraph(graph, { flow: state.flow, date: selectedDate });
    const allowed = filterSharedFlowGraph(dateFiltered, state.flow);
    const query = search.value.trim().toLocaleLowerCase('it');
    focused = focusCode || allowed.nodes.find(node => node.code.toLocaleLowerCase('it') === query)?.code || null;
    let codes = null;
    if (focused) {
      codes = neighbors(allowed, focused).all;
      if (focusCode && query) {
        const matches = new Set(allowed.nodes.filter(node =>
          `${node.code} ${node.description || ''}`.toLocaleLowerCase('it').includes(query)).map(node => node.id));
        codes = new Set([...codes].filter(code => code === focusCode || matches.has(code)));
      }
    }
    else if (query) codes = new Set(allowed.nodes.filter(node =>
      `${node.code} ${node.description || ''}`.toLocaleLowerCase('it').includes(query)).map(node => node.id));
    displayed = codes ? {
      ...allowed,
      nodes: allowed.nodes.filter(node => codes.has(node.id)),
      transitions: allowed.transitions.filter(edge => codes.has(edge.source) && codes.has(edge.target)),
    } : allowed;
    // In a focal view, a removed focal card must not leave unrelated neighbors on screen.
    if (focused && !displayed.nodes.some(node => node.id === focused)) displayed = { ...displayed, nodes: [], transitions: [] };
    geometry = layout(displayed, focused, referenceDetail);
    viewport.replaceChildren();
    const edgeLayer = svgElement('g', { fill: 'none', 'pointer-events': 'none' });
    const nodeLayer = svgElement('g');
    viewport.append(edgeLayer, nodeLayer);
    const pathElements = [];
    for (const edge of displayed.transitions) {
      const source = geometry.positions.get(edge.source);
      const target = geometry.positions.get(edge.target);
      if (!source || !target) continue;
      const prominent = focused && (edge.source === focused || edge.target === focused)
        || highlighted.has(edge.source) && highlighted.has(edge.target);
      const path = svgElement('path', {
        d: pathFor(source, target, edge.source === edge.target, referenceDetail ? 240 : NODE_WIDTH, referenceDetail ? 100 : NODE_HEIGHT),
        stroke: referenceDetail ? '#b1b2bc' : prominent ? '#13837d' : '#95b3b3',
        'stroke-width': referenceDetail ? 1.4 : prominent ? 1.8 : 1.1,
        opacity: referenceDetail ? 1 : prominent ? 0.85 : (displayed.transitions.length > 100 ? 0.32 : 0.65),
        'marker-end': `url(#${id}-${prominent && !referenceDetail ? 'arrow-active' : 'arrow'})`,
      });
      if (referenceDetail) path.setAttribute('stroke-dasharray', '6 6');
      edgeLayer.append(path);
      pathElements.push({ element: path, edge, prominent });
    }
    for (const header of geometry.headers) {
      nodeLayer.append(svgElement('text', { x: header.x, y: header.y, fill: header.color, 'font-size': 12, 'font-family': 'Inter, system-ui, sans-serif', 'font-weight': 600 }, `${header.label} · ${header.count}`));
    }
    for (const node of displayed.nodes) {
      const position = geometry.positions.get(node.id);
      if (!position) continue;
      const phase = phaseFor(node);
      const prominent = node.id === focused || highlighted.has(node.id);
      const group = svgElement('g', { class: 'graph-node', transform: `translate(${position.x} ${position.y})`, 'data-node': node.id });
      const versions = node.versions || [];
      const membership = [...new Set(versions.map(version => version.flow.expression || (referenceDetail ? 'tutti i flussi' : 'Non indicato')))].join(' · ')
        || (referenceDetail && node.kind === 'terminal' ? 'tutti i flussi' : '');
      const phaseLabel = position.both ? 'Precedente e successiva' : phase.label;
      group.append(svgElement('title', {}, [node.code, node.description, `Fase: ${phase.label}`, `Flussi: ${membership}`, ...versions.map(version => `Versione ${version.version || '—'} · ${version.validFrom || 'inizio non indicato'} → ${version.validTo || 'fine non indicata'}`)].filter(Boolean).join('\n')));
      if (referenceDetail) {
        const selected = node.id === focused;
        const phaseText = `FASE: ${phase.label.toLocaleUpperCase('it')}`;
        const badgeWidth = Math.min(218, phaseText.length * 7.2 + 12);
        group.append(svgElement('rect', { width: 240, height: 100, rx: 10, fill: selected ? '#006e6f' : '#fefdfb', stroke: selected ? '#006e6f' : '#e2e8f0', 'stroke-width': selected ? 1 : 2.2 }));
        group.append(svgElement('text', { class: 'graph-code', x: 14, y: 32, fill: selected ? '#fff' : '#0a1d26', 'font-family': '"JetBrains Mono", ui-monospace, monospace', 'font-size': 17, 'font-weight': selected ? 600 : 500 }, node.code));
        group.append(svgElement('rect', { class: 'graph-phase-badge', x: 14, y: 43, width: badgeWidth, height: 22, rx: 4, fill: selected ? '#007d92' : phase.fill, stroke: selected ? '#008ba7' : phase.border, 'stroke-width': 1.2 }));
        group.append(svgElement('text', { class: 'graph-phase-label', x: 20, y: 58, fill: selected ? '#fff' : phase.color, 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 12, 'font-weight': 700 }, phaseText));
        group.append(svgElement('text', { x: 14, y: 81, fill: selected ? '#d5efed' : '#263c43', 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 12, 'font-weight': selected ? 600 : 400 }, `flussi: ${clip(membership, 29)}`));
        for (const x of [2, 238]) group.append(svgElement('circle', { cx: x, cy: 50, r: 3, fill: '#16232b', stroke: '#fff', 'stroke-width': 1 }));
      } else {
        group.append(svgElement('rect', { width: NODE_WIDTH, height: NODE_HEIGHT, rx: 7, fill: phase.fill, stroke: prominent ? '#087d77' : '#b8d2cf', 'stroke-width': prominent ? 2.8 : 1.15 }));
        group.append(svgElement('rect', { width: 4, height: NODE_HEIGHT - 20, x: 0, y: 10, rx: 2, fill: phase.color }));
        group.append(svgElement('text', { x: 13, y: 23, fill: '#204a49', 'font-family': '"JetBrains Mono", ui-monospace, monospace', 'font-size': node.kind === 'terminal' ? 12 : 14, 'font-weight': 600 }, node.kind === 'terminal' ? 'STATO FINALE' : node.code));
        group.append(svgElement('text', { x: 13, y: 41, fill: phase.color, 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 10.5 }, phaseLabel));
      }
      if (node.kind === 'scheda') {
        if (!referenceDetail) group.append(svgElement('text', { x: 13, y: 57, fill: '#637e7b', 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 10 }, `Flussi: ${clip(membership, 29)}`));
        group.setAttribute('role', 'button');
        group.setAttribute('tabindex', '0');
        group.setAttribute('aria-label', `Apri scheda ${node.code}. ${node.description || ''}. ${phase.label}. Flussi ${membership}.`);
        const activate = () => onSheet(node.code);
        group.addEventListener('click', activate);
        group.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        });
        const emphasize = active => {
          for (const item of pathElements) {
            const connected = item.edge.source === node.id || item.edge.target === node.id;
            item.element.setAttribute('opacity', active ? (connected ? '1' : '0.12') : item.prominent ? '0.85' : displayed.transitions.length > 100 ? '0.32' : '0.65');
            item.element.setAttribute('stroke-width', active && connected ? '2.2' : item.prominent ? '1.8' : '1.1');
          }
        };
        group.addEventListener('pointerenter', () => emphasize(true));
        group.addEventListener('pointerleave', () => emphasize(false));
        group.addEventListener('focus', () => emphasize(true));
        group.addEventListener('blur', () => emphasize(false));
      }
      nodeLayer.append(group);
      const phaseLabelElement = group.querySelector('.graph-phase-label');
      if (phaseLabelElement) group.querySelector('.graph-phase-badge').setAttribute('width', String(Math.min(218, phaseLabelElement.getComputedTextLength() + 12)));
    }
    empty.hidden = displayed.nodes.length > 0;
    empty.textContent = focused
      ? `La scheda ${focused} non è presente nel flusso selezionato con validità attuale.`
      : 'Nessuna scheda corrisponde alla ricerca o al flusso selezionato.';
    const codeCount = displayed.nodes.filter(node => node.kind === 'scheda').length;
    counts.textContent = `${codeCount} schede · ${displayed.transitions.length} collegamenti${state.flow ? ` · Flusso ${state.flow}` : ''} · Validità ${selectedDate.split('-').reverse().join('/')}`;
    if (frame != null) win.cancelAnimationFrame?.(frame);
    frame = win.requestAnimationFrame ? win.requestAnimationFrame(() => fit(false)) : null;
    if (frame == null) fit(false);
  }

  function openFlowDialog() {
    if (!state.flow || modalCleanup || disposed) return;
    const previousFocus = doc.activeElement;
    const chosenFlow = state.flow;
    const dialog = el('dialog', 'dialog pcp-flow-dialog');
    const headingId = `${id}-flow-heading`;
    dialog.setAttribute('aria-labelledby', headingId);
    const heading = el('div', 'graph-dialog-heading');
    const title = el('h2', '', `Flusso ${chosenFlow}`);
    title.id = headingId;
    const close = button('Chiudi', () => modalCleanup?.());
    close.setAttribute('aria-label', `Chiudi il flusso ${chosenFlow}`);
    heading.append(title, close);
    const body = el('div');
    dialog.append(heading, body);
    doc.body.append(dialog);
    const detailCodes = displayed?.nodes.map(node => node.id) || [focusCode];
    const cleanupGraph = renderGraphView(body, {
      graph, flow: chosenFlow, highlightCodes: detailCodes, flowLocked: true,
      onSheet: code => { modalCleanup?.(); onSheet(code); },
    });
    const closeDialog = () => {
      if (!modalCleanup) return;
      modalCleanup = null;
      cleanupGraph();
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.remove();
      state.flow = null;
      flowSelect.value = '';
      fullFlowButton.disabled = true;
      if (!disposed) draw();
      if (previousFocus?.isConnected) previousFocus.focus();
    };
    modalCleanup = closeDialog;
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog();
    });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else { dialog.setAttribute('open', ''); dialog.setAttribute('aria-modal', 'true'); }
    close.focus();
  }

  search.addEventListener('input', draw);
  flowSelect.addEventListener('change', () => {
    state.flow = flowSelect.value || null;
    if (fullFlowButton) fullFlowButton.disabled = !state.flow;
    draw();
    if (focusCode && state.flow) openFlowDialog();
  });
  svg.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const bounds = svg.getBoundingClientRect();
    zoomBy(Math.exp(-event.deltaY * 0.003), { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
  }, { passive: false });
  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest?.('[data-node]')) return;
    state.dragging = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: state.x, panY: state.y };
    svg.setPointerCapture?.(event.pointerId);
    svg.classList.add('is-dragging');
  });
  svg.addEventListener('pointermove', event => {
    const drag = state.dragging;
    if (!drag || drag.pointerId !== event.pointerId) return;
    state.x = drag.panX + event.clientX - drag.x;
    state.y = drag.panY + event.clientY - drag.y;
    transform();
  });
  const stopDrag = event => {
    if (state.dragging?.pointerId !== event.pointerId) return;
    if (svg.hasPointerCapture?.(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    state.dragging = null;
    svg.classList.remove('is-dragging');
  };
  svg.addEventListener('pointerup', stopDrag);
  svg.addEventListener('pointercancel', stopDrag);
  shell.addEventListener('keydown', event => {
    if (event.key === 'Escape' && typeof onClose === 'function' && !modalCleanup) {
      event.preventDefault();
      onClose();
    }
  });
  draw();

  return () => {
    if (disposed) return;
    disposed = true;
    modalCleanup?.();
    if (frame != null) win.cancelAnimationFrame?.(frame);
    if (state.dragging && svg.hasPointerCapture?.(state.dragging.pointerId)) svg.releasePointerCapture(state.dragging.pointerId);
    shell.remove();
  };
}

/**
 * The reference page is a sheet navigator with a neighborhood graph. The full
 * graph is reserved for the secondary flow window; focusCode keeps the existing
 * detail-dialog API used by the schema view.
 */
export function renderOrchestratorView(container, options = {}) {
  if (options.focusCode) return renderGraphView(container, options);
  const { graph, onSheet = () => {}, flow = null } = options;
  if (!container || !graph) throw new TypeError('Contenitore e dati dell’orchestratore sono necessari.');
  const doc = container.ownerDocument;
  const id = `pcp-orchestrator-browser-${++instance}`;
  const selectedDate = localToday();
  const current = filterSharedFlowGraph(filterOrchestratorGraph(graph, { date: selectedDate }));
  // normalizeOrchestratorRows preserves workbook order, which is also the order
  // of the left-hand list in the supplied reference.
  const sheets = current.nodes.filter(node => node.kind === 'scheda');
  const nodesByCode = new Map(current.nodes.map(node => [node.id, node]));
  const state = { selected: nodesByCode.has('PL1_1') ? 'PL1_1' : sheets[0]?.id || null, flow: flow == null ? null : String(flow) };
  let disposed = false;
  let cleanupCanvas = () => {};
  let cleanupModal = null;
  const el = (name, className = '', content = '') => {
    const element = doc.createElement(name);
    if (className) element.className = className;
    if (content) element.textContent = content;
    return element;
  };
  const button = (label, className, action) => {
    const element = el('button', className, label);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };
  const badge = (node, prefix = '') => {
    const phase = phaseFor(node);
    const element = el('span', 'orchestrator-phase-badge', `${prefix}${phase.label.toLocaleUpperCase('it')}`);
    element.style.color = phase.color;
    element.style.backgroundColor = phase.fill;
    element.style.borderColor = phase.border;
    return element;
  };

  const shell = el('section', 'orchestrator-browser');
  shell.setAttribute('aria-label', 'Esplora il flusso delle schede PCP');
  const style = el('style');
  style.textContent = `
    .orchestrator-browser{width:100%;min-width:0;color:#0a1d26}
    .orchestrator-browser *{box-sizing:border-box}
    .orchestrator-browser .orchestrator-phase-legend{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;line-height:19px;color:#58666d;margin:0 0 12px}
    .orchestrator-browser .orchestrator-phase-badge{display:inline-block;white-space:nowrap;border:1px solid;border-radius:3px;padding:0 6px;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:10px;font-weight:400;line-height:17px}
    .orchestrator-browser .orchestrator-flow-filters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 16px;line-height:20px}
    .orchestrator-browser .orchestrator-flow-label{font-size:12px;color:#58666d}
    .orchestrator-browser .orchestrator-flow-chip{height:22px;border:1px solid #e2e8f0;border-radius:3px;background:transparent;color:#58666d;padding:0 6px;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px;line-height:20px;cursor:pointer}
    .orchestrator-browser .orchestrator-flow-chip[data-flow=""]{font-family:"IBM Plex Sans",Arial,sans-serif;font-weight:600}
    .orchestrator-browser .orchestrator-flow-chip:hover{background:#e8f1ef}
    .orchestrator-browser .orchestrator-flow-chip[aria-pressed=true]{color:white;background:#006e6f;border-color:#006e6f}
    .orchestrator-browser .orchestrator-browser-body{display:grid;grid-template-columns:260px minmax(0,1fr);gap:16px;align-items:start}
    .orchestrator-browser .orchestrator-sidebar{min-width:0;padding:8px;background:#fefdfb;border:1px solid #e2e8f0;border-radius:8px}
    .orchestrator-browser .orchestrator-search-wrap{position:relative}
    .orchestrator-browser .orchestrator-search-wrap svg{position:absolute;left:9px;top:10px;width:14px;height:14px;stroke:#58666d;fill:none;stroke-width:1.6;pointer-events:none}
    .orchestrator-browser .orchestrator-search{display:block;width:100%;height:34px;margin:0;padding:7px 10px 7px 30px;border:1px solid #e2e8f0;border-radius:6px;outline:none;background:#fefdfb;color:#0a1d26;font:14px/18px "IBM Plex Sans",Arial,sans-serif}
    .orchestrator-browser .orchestrator-search:focus{border-color:#69b3b0;box-shadow:0 0 0 2px #007e8114}
    .orchestrator-browser .orchestrator-search::placeholder{color:#8a989c}
    .orchestrator-browser .orchestrator-sheet-list{margin-top:8px;max-height:calc(100vh - 330px);min-height:570px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#949494 transparent;padding-right:6px}
    .orchestrator-browser .orchestrator-sheet-list::-webkit-scrollbar{width:8px}
    .orchestrator-browser .orchestrator-sheet-list::-webkit-scrollbar-thumb{background:#949494;border-radius:5px}
    .orchestrator-browser .orchestrator-sheet-list::-webkit-scrollbar-track{background:transparent}
    .orchestrator-browser .orchestrator-sheet{display:flex;align-items:center;gap:8px;width:100%;height:28px;min-height:28px;padding:3px 8px;border:0;border-radius:3px;text-align:left;background:transparent;color:#0a1d26;cursor:pointer}
    .orchestrator-browser .orchestrator-sheet:hover{background:#eaf2ef}
    .orchestrator-browser .orchestrator-sheet[aria-pressed=true]{background:#006e6f;color:#fff}
    .orchestrator-browser .orchestrator-sheet-code{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:14px;line-height:22px;white-space:nowrap}
    .orchestrator-browser .orchestrator-sheet-phase{font-size:12px;line-height:18px;white-space:nowrap}
    .orchestrator-browser .orchestrator-sheet[aria-pressed=true] .orchestrator-sheet-phase{color:#fff!important}
    .orchestrator-browser .orchestrator-main{min-width:0;display:grid;gap:12px}
    .orchestrator-browser .orchestrator-summary{min-width:0;min-height:150px;padding:12px;background:#fefdfb;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;line-height:20px}
    .orchestrator-browser .orchestrator-summary-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-height:24px;margin-bottom:6px}
    .orchestrator-browser .orchestrator-summary h2{margin:0;color:#0a1d26;font:600 18px/24px 'JetBrains Mono',ui-monospace,monospace}
    .orchestrator-browser .orchestrator-open-model{margin-inline-start:auto;color:#00848b;text-decoration:none;font-size:12px;font-weight:400;line-height:20px;white-space:nowrap}
    .orchestrator-browser .orchestrator-open-model:hover{text-decoration:underline}
    .orchestrator-browser .orchestrator-summary-description{margin:0 0 6px;color:#58666d;font-size:14px;line-height:20px;overflow-wrap:anywhere}
    .orchestrator-browser .orchestrator-summary-row{display:flex;align-items:baseline;gap:4px;flex-wrap:wrap;min-height:22px;color:#0a1d26}
    .orchestrator-browser .orchestrator-related-code{display:inline-block;padding:0 6px;border:0;border-radius:3px;background:#cef0ee;color:#00656c;font:500 12px/20px 'JetBrains Mono',ui-monospace,monospace;white-space:nowrap}
    .orchestrator-browser button.orchestrator-related-code{cursor:pointer}
    .orchestrator-browser button.orchestrator-related-code:hover{background:#afe4df}
    .orchestrator-browser .orchestrator-detail-panel{min-width:0;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fefdfb}
    .orchestrator-browser .orchestrator-detail-heading{display:flex;align-items:center;gap:8px;min-height:33px;padding:7px 12px;border-bottom:1px solid #e2e8f0;background:#f7f7f3;font:500 12px/18px 'JetBrains Mono',ui-monospace,monospace;color:#58666d}
    .orchestrator-browser .orchestrator-detail-heading strong{color:#0a1d26;font-weight:500}
    .orchestrator-browser .orchestrator-list-empty{margin:10px 5px;color:#58666d;font-size:12px}
    .orchestrator-browser .orchestrator-flow-diagnostics{margin-top:12px;color:#776b4b;font-size:12px;line-height:18px}
    .orchestrator-browser .orchestrator-flow-diagnostics summary{cursor:pointer}
    @media(max-width:700px){
      .orchestrator-browser .orchestrator-browser-body{grid-template-columns:minmax(0,1fr);gap:12px}
      .orchestrator-browser .orchestrator-sheet-list{max-height:168px;min-height:0}
      .orchestrator-browser .orchestrator-summary{min-height:0}
      .orchestrator-browser .orchestrator-summary-heading{gap:6px}
      .orchestrator-browser .orchestrator-flow-filters{gap:5px}
      .orchestrator-browser .pcp-orchestrator.reference-detail .graph-canvas{height:430px}
    }
  `;
  shell.append(style);
  const legend = el('div', 'orchestrator-phase-legend');
  legend.append(el('span', '', 'Fasi:'));
  for (const phase of PHASES) legend.append(badge({ phase: phase.key }));
  shell.append(legend);
  const filters = el('div', 'orchestrator-flow-filters');
  filters.setAttribute('aria-label', 'Filtra per flusso');
  filters.append(el('span', 'orchestrator-flow-label', 'Filtra per flusso:'));
  const chipButtons = [];
  for (const value of ['', ...graph.flows.map(String)]) {
    const chip = button(value || 'tutti', 'orchestrator-flow-chip', () => {
      state.flow = value || null;
      updateChips();
      drawDetails();
      if (state.flow) openFlow();
    });
    chip.dataset.flow = value;
    chip.setAttribute('aria-pressed', String((state.flow || '') === value));
    chipButtons.push(chip);
    filters.append(chip);
  }
  shell.append(filters);
  const body = el('div', 'orchestrator-browser-body');
  const sidebar = el('aside', 'orchestrator-sidebar');
  sidebar.setAttribute('aria-label', 'Schede dell’orchestratore');
  const searchWrap = el('div', 'orchestrator-search-wrap');
  const searchIcon = doc.createElementNS(SVG_NS, 'svg');
  searchIcon.setAttribute('viewBox', '0 0 20 20');
  searchIcon.setAttribute('aria-hidden', 'true');
  const circle = doc.createElementNS(SVG_NS, 'circle');
  for (const [name, value] of Object.entries({ cx: 8, cy: 8, r: 5.5 })) circle.setAttribute(name, String(value));
  const handle = doc.createElementNS(SVG_NS, 'path');
  handle.setAttribute('d', 'M12 12L17 17');
  searchIcon.append(circle, handle);
  const search = el('input', 'orchestrator-search');
  search.type = 'search';
  search.placeholder = 'Cerca scheda...';
  search.setAttribute('aria-label', 'Cerca una scheda nel grafo');
  searchWrap.append(searchIcon, search);
  const list = el('div', 'orchestrator-sheet-list');
  sidebar.append(searchWrap, list);
  const main = el('div', 'orchestrator-main');
  const summary = el('section', 'orchestrator-summary');
  summary.setAttribute('aria-label', 'Riepilogo della scheda selezionata');
  const detail = el('section', 'orchestrator-detail-panel');
  const detailHeading = el('div', 'orchestrator-detail-heading');
  const headingCode = el('strong');
  detailHeading.append(doc.createTextNode('FLUSSO - DETTAGLIO'), headingCode);
  const canvasHost = el('div', 'orchestrator-canvas-host');
  detail.append(detailHeading, canvasHost);
  main.append(summary, detail);
  body.append(sidebar, main);
  shell.append(body);
  const ambiguous = graph.diagnostics.filter(item => item.code === 'ambiguous-flow');
  if (ambiguous.length) {
    const diagnostics = el('details', 'orchestrator-flow-diagnostics');
    diagnostics.append(el('summary', '', `${ambiguous.length} valori di flusso non interpretabili nella fonte ANAC`));
    const items = el('ul');
    for (const item of ambiguous) items.append(el('li', '', `${item.scheda}: ${item.raw} (riga ${item.row}). Il valore originale è conservato senza attribuire flussi non espliciti.`));
    diagnostics.append(items);
    shell.append(diagnostics);
  }
  container.append(shell);

  function updateChips() {
    for (const chip of chipButtons) chip.setAttribute('aria-pressed', String(chip.dataset.flow === (state.flow || '')));
  }

  function drawList() {
    list.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase('it');
    for (const node of sheets) {
      if (query && !`${node.code} ${node.phase} ${node.description || ''}`.toLocaleLowerCase('it').includes(query)) continue;
      const item = button('', 'orchestrator-sheet', () => select(node.id));
      item.dataset.code = node.code;
      item.setAttribute('aria-pressed', String(node.id === state.selected));
      const code = el('span', 'orchestrator-sheet-code', node.code);
      const phase = el('span', 'orchestrator-sheet-phase', node.phase || phaseFor(node).label.toLocaleLowerCase('it'));
      phase.style.color = phaseFor(node).color;
      item.append(code, phase);
      list.append(item);
    }
    if (!list.childElementCount) list.append(el('p', 'orchestrator-list-empty', 'Nessuna scheda trovata.'));
  }

  function select(code, clearSearch = false) {
    if (!nodesByCode.has(code) || nodesByCode.get(code).kind !== 'scheda') return;
    state.selected = code;
    if (clearSearch) search.value = '';
    drawList();
    drawDetails();
    const selected = [...list.querySelectorAll('.orchestrator-sheet')].find(item => item.dataset.code === code);
    if (selected) {
      const top = selected.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + selected.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = Math.max(0, top - list.clientHeight / 2 + selected.offsetHeight / 2);
      }
    }
  }

  function relationRow(label, codes) {
    const row = el('div', 'orchestrator-summary-row');
    row.append(doc.createTextNode(`${label}: `));
    if (!codes.length) row.append(doc.createTextNode('—'));
    for (const code of codes) {
      const target = nodesByCode.get(code);
      row.append(target?.kind === 'scheda'
        ? button(code, 'orchestrator-related-code', () => select(code, true))
        : el('span', 'orchestrator-related-code', code));
    }
    return row;
  }

  function visibleGraph() {
    return state.flow ? filterSharedFlowGraph(filterOrchestratorGraph(graph, { flow: state.flow, date: selectedDate }), state.flow) : current;
  }

  function drawDetails() {
    if (disposed) return;
    cleanupCanvas();
    canvasHost.replaceChildren();
    summary.replaceChildren();
    const node = nodesByCode.get(state.selected);
    if (!node) {
      summary.append(el('p', '', 'Nessuna scheda disponibile nell’orchestratore.'));
      headingCode.textContent = '';
      return;
    }
    const heading = el('div', 'orchestrator-summary-heading');
    heading.append(el('h2', '', node.code), badge(node, 'FASE: '));
    const open = el('a', 'orchestrator-open-model', 'Apri modello dati →');
    open.href = `#/scheda/${encodeURIComponent(node.code)}`;
    open.addEventListener('click', event => { event.preventDefault(); onSheet(node.code); });
    heading.append(open);
    const flowText = [...new Set(node.versions.map(version => version.flow.expression).filter(Boolean))].join(' · ') || '—';
    const membership = el('div', 'orchestrator-summary-row', `Flussi di appartenenza: ${flowText}`);
    const related = neighbors(visibleGraph(), node.id);
    summary.append(heading, el('p', 'orchestrator-summary-description', node.description), membership,
      relationRow('Precedenti', [...related.previous]), relationRow('Successive', [...related.next]));
    headingCode.textContent = node.code;
    cleanupCanvas = renderGraphView(canvasHost, {
      graph, focusCode: node.id, flow: state.flow, referenceDetail: true,
      onSheet: code => select(code, true),
    });
  }

  function openFlow() {
    if (!state.flow || cleanupModal || disposed) return;
    const previousFocus = doc.activeElement;
    const chosenFlow = state.flow;
    const dialog = el('dialog', 'dialog pcp-flow-dialog');
    const headingId = `${id}-flow-heading`;
    dialog.setAttribute('aria-labelledby', headingId);
    const heading = el('div', 'graph-dialog-heading');
    const title = el('h2', '', `Flusso ${chosenFlow}`);
    title.id = headingId;
    heading.append(title, button('Chiudi', 'button', () => cleanupModal?.()));
    const dialogBody = el('div');
    dialog.append(heading, dialogBody);
    doc.body.append(dialog);
    const highlights = [...neighbors(visibleGraph(), state.selected).all];
    const cleanupGraph = renderGraphView(dialogBody, {
      graph, flow: chosenFlow, flowLocked: true, highlightCodes: highlights,
      onSheet: code => { cleanupModal?.(); select(code, true); },
    });
    const close = () => {
      if (!cleanupModal) return;
      cleanupModal = null;
      cleanupGraph();
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.remove();
      state.flow = null;
      updateChips();
      if (!disposed) drawDetails();
      if (previousFocus?.isConnected) previousFocus.focus();
    };
    cleanupModal = close;
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
    });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else { dialog.setAttribute('open', ''); dialog.setAttribute('aria-modal', 'true'); }
    heading.querySelector('button').focus();
  }

  search.addEventListener('input', drawList);
  drawList();
  drawDetails();
  return () => {
    if (disposed) return;
    disposed = true;
    cleanupModal?.();
    cleanupCanvas();
    shell.remove();
  };
}
