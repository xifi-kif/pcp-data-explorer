import { filterOrchestratorGraph, matchesFlow } from '../data/orchestrator.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PHASES = [
  { key: 'pianificazione', label: 'Pianificazione', fill: '#eef7fb', color: '#426f91' },
  { key: 'pubblicazione', label: 'Pubblicazione', fill: '#edf7f6', color: '#247b76' },
  { key: 'affidamento', label: 'Affidamento', fill: '#fff7e8', color: '#9b731c' },
  { key: 'aggiudicazione', label: 'Aggiudicazione', fill: '#f4f0fb', color: '#7b5ca3' },
  { key: 'esecuzione', label: 'Esecuzione', fill: '#eef6ef', color: '#577c5c' },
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
    || { key: 'altro', label: node.kind === 'terminal' ? 'Stato finale' : 'Altre schede', fill: '#f5f7f7', color: '#657979' };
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

function layout(graph, focusCode) {
  const positions = new Map();
  const headers = [];
  let height = 180;
  let width = 0;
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

function pathFor(source, target, selfLoop) {
  const sy = source.y + NODE_HEIGHT / 2;
  const ty = target.y + NODE_HEIGHT / 2;
  if (selfLoop) {
    const x = source.x + NODE_WIDTH;
    return `M${x},${sy - 13} C${x + 65},${sy - 57} ${x + 65},${sy + 57} ${x},${sy + 13}`;
  }
  const forward = target.x > source.x;
  const sameColumn = target.x === source.x;
  const sx = source.x + (forward || sameColumn ? NODE_WIDTH : 0);
  const tx = target.x + (forward ? 0 : NODE_WIDTH);
  const offset = sameColumn ? Math.min(90, 38 + Math.abs(ty - sy) * 0.06) : Math.max(34, Math.abs(tx - sx) * 0.45);
  const c1 = sx + (forward || sameColumn ? offset : -offset);
  const c2 = tx + (forward ? -offset : offset);
  return `M${sx},${sy} C${c1},${sy} ${c2},${ty} ${tx},${ty}`;
}

/**
 * Render a runtime-loaded orchestrator. Returns an idempotent cleanup function.
 * focusCode gives a neighborhood view; its flow picker opens a full-flow dialog.
 */
export function renderOrchestratorView(container, {
  graph,
  focusCode = null,
  flow = null,
  onSheet = () => {},
  onClose = null,
  highlightCodes = [],
  flowLocked = false,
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

  const shell = el('section', 'pcp-orchestrator graph-shell');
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
  const pattern = svgElement('pattern', { id: `${id}-grid`, width: 18, height: 18, patternUnits: 'userSpaceOnUse' });
  pattern.append(svgElement('circle', { cx: 1, cy: 1, r: 0.75, fill: '#d8e5e4' }));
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
    state.zoom = Math.max(0.08, Math.min(1.1, (width - 36) / geometry.width, all ? (height - 36) / geometry.height : 1));
    state.x = (width - geometry.width * state.zoom) / 2;
    const focalPosition = focused && geometry.positions.get(focused);
    state.y = all ? (height - geometry.height * state.zoom) / 2 : focalPosition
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
    geometry = layout(displayed, focused);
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
        d: pathFor(source, target, edge.source === edge.target),
        stroke: prominent ? '#13837d' : '#95b3b3',
        'stroke-width': prominent ? 1.8 : 1.1,
        opacity: prominent ? 0.85 : (displayed.transitions.length > 100 ? 0.32 : 0.65),
        'marker-end': `url(#${id}-${prominent ? 'arrow-active' : 'arrow'})`,
      });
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
      const membership = [...new Set(versions.map(version => version.flow.expression || 'Non indicato'))].join(' · ');
      const phaseLabel = position.both ? 'Precedente e successiva' : phase.label;
      group.append(svgElement('title', {}, [node.code, node.description, `Fase: ${phase.label}`, `Flussi: ${membership}`, ...versions.map(version => `Versione ${version.version || '—'} · ${version.validFrom || 'inizio non indicato'} → ${version.validTo || 'fine non indicata'}`)].filter(Boolean).join('\n')));
      group.append(svgElement('rect', { width: NODE_WIDTH, height: NODE_HEIGHT, rx: 7, fill: phase.fill, stroke: prominent ? '#087d77' : '#b8d2cf', 'stroke-width': prominent ? 2.8 : 1.15 }));
      group.append(svgElement('rect', { width: 4, height: NODE_HEIGHT - 20, x: 0, y: 10, rx: 2, fill: phase.color }));
      group.append(svgElement('text', { x: 13, y: 23, fill: '#204a49', 'font-family': '"JetBrains Mono", ui-monospace, monospace', 'font-size': node.kind === 'terminal' ? 12 : 14, 'font-weight': 600 }, node.kind === 'terminal' ? 'STATO FINALE' : node.code));
      group.append(svgElement('text', { x: 13, y: 41, fill: phase.color, 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 10.5 }, phaseLabel));
      if (node.kind === 'scheda') {
        group.append(svgElement('text', { x: 13, y: 57, fill: '#637e7b', 'font-family': 'Inter, system-ui, sans-serif', 'font-size': 10 }, `Flussi: ${clip(membership, 29)}`));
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
    const cleanupGraph = renderOrchestratorView(body, {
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
