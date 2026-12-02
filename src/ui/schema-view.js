import { splitVersion } from '../data/catalog.js';
import { schemaType, referenceLocation } from '../data/schemas.js';
import { sourceUrl } from '../data/source.js';

const canonicalPath = value => String(value).replace(/^\$\.?/, '').replace(/^anacForm\.?/, '')
  .replace(/\[(?:\*|\d*)\]/g, '').replace(/^\.+|\.+$/g, '');
const childPath = (parent, name) => /^[A-Za-z_$][\w$]*$/.test(name)
  ? `${parent}.${name}` : `${parent}[${JSON.stringify(name)}]`;

/** Explicit FEEL property references only; this is navigation, not validation. */
export function matchingRules(rules, jsonPath) {
  const field = canonicalPath(jsonPath);
  if (!field) return [];
  return (rules || []).filter(rule => (rule.inputs || []).some(input => {
    const text = String(input.text || '').replace(/"(?:\\.|[^"\\])*"/g, '""');
    const aliases = new Map();
    for (const match of text.matchAll(/\b(?:some|every|for)\s+([A-Za-z_]\w*)\s+in\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g)) {
      aliases.set(match[1], match[2]);
    }
    const references = [...text.matchAll(/\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+/g)].map(match => {
      const parts = match[0].split('.');
      if (aliases.has(parts[0])) parts[0] = aliases.get(parts[0]);
      return canonicalPath(parts.join('.'));
    });
    return references.some(reference => reference === field || reference.startsWith(`${field}.`));
  }));
}

/** Quote all CSV cells and neutralize spreadsheet formulas in downloaded text. */
export function schemaRowsToCsv(rows) {
  const cell = value => {
    let text = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [['Campo (JSONPath)', 'Tipo', 'Struttura', 'Obbligatorio nel contenitore', 'Contenitore facoltativo', 'Descrizione', 'Regole']];
  for (const row of rows) lines.push([
    row.jsonPath, row.typeLabel, row.structure, row.required ? 'Sì' : 'No',
    row.conditional ? 'Sì' : 'No', row.description,
    (row.rules || []).flatMap(rule => rule.errorCodes?.length ? rule.errorCodes : [rule.id]).join(', '),
  ]);
  return '\uFEFF' + lines.map(line => line.map(cell).join(';')).join('\r\n');
}

/**
 * Flatten a selected schema into real JSONPaths. `required` is local to each
 * containing object; `conditional` records optional ancestors and alternatives.
 * Cycles and limits are returned as warnings instead of silently truncating.
 */
export async function flattenSchemaFields(registry, schema, { path, pointer = '', maxDepth = 16, maxRows = 15000 } = {}) {
  const rows = [];
  const warnings = new Set();
  const keyOf = location => `${location.path}#${location.pointer || ''}`;
  async function walk(value, location, jsonPath, conditional, ancestors, depth, variant = '') {
    if (depth > maxDepth) { warnings.add(`Profondità massima raggiunta in ${jsonPath}; apri lo schema collegato per proseguire.`); return; }
    if (rows.length >= maxRows) { warnings.add(`Elenco limitato a ${maxRows} campi; seleziona uno schema più specifico.`); return; }
    if (value?.$ref) {
      const target = await registry.resolve(value.$ref, registry.location(value, location).path);
      const key = keyOf(target);
      if (ancestors.has(key)) { warnings.add(`Riferimento ricorsivo in ${jsonPath}: ${target.name}.`); return; }
      ancestors = new Set([...ancestors, key]);
      value = target.schema;
      location = target;
    }
    const expanded = await registry.expand(value, location);
    if (expanded?.['x-explorer-cycle']) warnings.add(`Ereditarietà ricorsiva in ${jsonPath}; i campi disponibili restano visibili.`);
    if (schemaType(expanded) === 'array' && expanded.items) {
      await walk(expanded.items, registry.location(expanded.items, location), `${jsonPath}[*]`, conditional, ancestors, depth + 1, variant);
      return;
    }
    const fields = await registry.fields(expanded, location);
    for (const field of fields) {
      if (rows.length >= maxRows) { warnings.add(`Elenco limitato a ${maxRows} campi; seleziona uno schema più specifico.`); break; }
      const fieldPath = childPath(jsonPath, field.name);
      const structure = field.type === 'array' ? 'array' : field.type === 'object' ? 'object' : 'valore';
      rows.push({ ...field, jsonPath: fieldPath, conditional, structure: variant ? `${structure} · ${variant}` : structure });
      if (field.type === 'array' && field.schema.items) {
        await walk(field.schema.items, registry.location(field.schema.items, { path: field.path, pointer: field.pointer }),
          `${fieldPath}[*]`, conditional || !field.required, new Set(ancestors), depth + 1, variant);
      } else if (field.type === 'object' || field.schema.oneOf || field.schema.anyOf) {
        await walk(field.rawSchema, { path: field.path, pointer: field.pointer }, fieldPath,
          conditional || !field.required, new Set(ancestors), depth + 1, variant);
      }
    }
    for (const keyword of ['oneOf', 'anyOf']) {
      for (const [index, alternative] of (expanded?.[keyword] || []).entries()) {
        await walk(alternative, registry.location(alternative, location), jsonPath, true,
          new Set(ancestors), depth + 1, `${keyword} ${index + 1}`);
      }
    }
  }
  const location = registry.location(schema, { path, pointer });
  await walk(schema, location, '$', false, new Set([keyOf(location)]), 0);
  return { rows, warnings: [...warnings] };
}

function node(tag, className = '', text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function append(parent, ...children) { for (const child of children) if (child) parent.append(child); return parent; }
function badge(text, required = false) { return node('span', `badge${required ? ' required' : ''}`, text); }
function errorText(error) { return error?.message || 'Impossibile leggere il modello dati.'; }
function errorMapOf(errors) {
  if (errors instanceof Map) return errors;
  if (Array.isArray(errors)) return new Map(errors.map(item => [item.codice, item.descrizione?.it || item.descrizione || '']));
  return new Map(Object.entries(errors || {}));
}
function errorDescription(value) { return typeof value === 'string' ? value : value?.descrizione?.it || value?.description || ''; }

/**
 * Render a complete detail view using live, parsed schemas.
 * Optional pointer focuses one schema after a reference navigation.
 * Callbacks: onNavigate({kind,path,pointer,title}), onTypology(name),
 * onOrchestrator(code), loadRules(versionedSheetId)->parsed DMN.
 * Returns cleanup; all network/parser errors are rendered inside the view.
 */
export async function renderSchemaView(container, {
  registry, path, title, description = '', kind = 'sheet', pointer = '', sheetCode,
  onNavigate, onTypology, onOrchestrator, loadRules = null, errors = [],
} = {}) {
  const controller = new AbortController();
  const state = { disposed: false, rules: [], rulesReady: !loadRules, rulesError: '', tab: 'schemas', flatRows: [], filter: '', onlyRequired: false };
  const cleanup = () => { state.disposed = true; controller.abort(); };
  const notice = node('div', 'schema-notice');
  const ruleSlots = new Set();
  const ruleElements = new Map();
  const errorMap = errorMapOf(errors);
  let flatGeneration = 0;
  let selectedEntry;
  let tableBody;
  let tableCount;
  let exportButton;
  const showError = (host, error) => {
    if (state.disposed) return;
    host.replaceChildren(node('p', 'empty-state', errorText(error)));
  };
  const listen = (element, eventName, action) => element.addEventListener(eventName, event => {
    if (state.disposed) return;
    try { Promise.resolve(action(event)).catch(error => showError(notice, error)); }
    catch (error) { showError(notice, error); }
  }, { signal: controller.signal });
  const button = (text, action, className = 'button') => {
    const item = node('button', className, text); item.type = 'button'; listen(item, 'click', action); return item;
  };
  const descriptionNode = text => {
    const result = node('p', 'schema-description');
    const pattern = /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g;
    let cursor = 0;
    for (const match of String(text || '').matchAll(pattern)) {
      result.append(document.createTextNode(String(text).slice(cursor, match.index)));
      let permitted = false;
      try {
        const url = new URL(match[2]);
        permitted = (url.hostname === 'raw.githubusercontent.com' || url.hostname === 'github.com')
          && url.pathname.startsWith('/anticorruzione/npa/');
      } catch { /* Leave unrecognized source text visible. */ }
      if (permitted) {
        const link = node('a', '', match[1]); link.href = match[2]; link.target = '_blank'; link.rel = 'noopener noreferrer'; result.append(link);
      } else result.append(document.createTextNode(match[0]));
      cursor = match.index + match[0].length;
    }
    result.append(document.createTextNode(String(text || '').slice(cursor)));
    return result;
  };
  const navigateReference = (reference, event) => {
    event?.preventDefault(); event?.stopPropagation();
    if (onNavigate) onNavigate({ kind: 'schema', path: reference.path, pointer: reference.pointer, title: reference.name });
  };
  const sourceLink = (sourcePath, label) => {
    const link = node('a', 'button', label);
    link.href = sourceUrl(sourcePath, registry.source?.commit || 'main');
    link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
  };
  const revealRule = rule => {
    const target = ruleElements.get(rule.id);
    if (target) { target.hidden = false; target.open = true; target.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  };
  const addRuleLinks = (host, jsonPath) => {
    host.replaceChildren();
    if (!loadRules) { host.append(node('span', 'muted', '—')); return; }
    if (!state.rulesReady) { host.append(node('span', 'muted', '…')); return; }
    const matches = matchingRules(state.rules, jsonPath);
    if (!matches.length) {
      const empty = node('span', 'muted', state.rulesError ? 'Non disponibili' : '—');
      empty.title = state.rulesError || 'Nessun riferimento testuale esplicito individuato.'; host.append(empty); return;
    }
    for (const rule of matches) {
      const code = rule.errorCodes?.join(', ') || `Regola ${rule.index}`;
      const link = button(code, event => { event.stopPropagation(); event.preventDefault(); revealRule(rule); }, 'code-badge');
      link.title = rule.description || 'Apri la regola semantica'; host.append(link);
    }
  };

  container.replaceChildren(node('div', 'empty-state', 'Caricamento del modello dati…'));
  try {
    let entries;
    if (pointer) {
      const resolved = await registry.resolve(`#${pointer}`, path);
      entries = [{ name: resolved.name, schema: resolved.schema, path: resolved.path, pointer: resolved.pointer }];
    } else entries = await registry.schemaEntries(path);
    if (state.disposed) return cleanup;
    if (!entries.length) throw new Error('Il documento non contiene schemi OpenAPI.');
    selectedEntry = entries.find(entry => /^Scheda.+Type$/.test(entry.name)) || entries[0];
    const fileStem = path.split('/').at(-1).replace(/^modello-dati-schede-/, '').replace(/\.ya?ml$/i, '');
    const identity = splitVersion(fileStem);
    const sheetId = sheetCode || (identity.version ? `${identity.code}_v${identity.version}` : identity.code);
    const header = node('header', 'detail-header');
    const titleRow = node('div', 'detail-title-row');
    titleRow.append(node('h1', '', title || selectedEntry.name));
    if (identity.version) titleRow.append(node('span', 'version-badge mono', `v${identity.version}`));
    titleRow.append(node('span', 'oas-badge mono', 'OAS 3.0'));
    append(header, titleRow, description ? descriptionNode(description) : null);
    const actions = node('div', 'toolbar');
    append(actions, sourceLink(path, `${path.split('/').at(-1)} ↗`));
    if (kind === 'sheet' && onOrchestrator) actions.append(button('Apri nell’orchestratore', () => onOrchestrator(identity.code)));
    header.append(actions);

    const tabs = node('div', 'tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Visualizzazione del modello dati');
    const treePanel = node('section', 'schema-tree');
    const flatPanel = node('section', 'schema-flat'); flatPanel.hidden = true;
    const treeTab = button('Schemi', () => selectTab('schemas'), 'tab active');
    const flatTab = button('Elenco campi', () => selectTab('fields'), 'tab');
    for (const tab of [treeTab, flatTab]) tab.setAttribute('role', 'tab');
    treeTab.setAttribute('aria-selected', 'true'); flatTab.setAttribute('aria-selected', 'false');
    append(tabs, treeTab, flatTab);
    const rulesPanel = node('section', 'panel semantic-rules');
    rulesPanel.hidden = !loadRules;
    const rulesHeading = node('h2', '', 'Regole semantiche');
    const ruleStatus = node('p', 'muted', loadRules ? 'Caricamento delle regole DMN…' : '');
    const ruleSearch = node('input'); ruleSearch.type = 'search'; ruleSearch.placeholder = 'Cerca una regola o un codice errore…'; ruleSearch.setAttribute('aria-label', 'Cerca nelle regole semantiche');
    const ruleList = node('div', 'rule-list');
    append(rulesPanel, rulesHeading, ruleStatus, ruleSearch, ruleList);
    listen(ruleSearch, 'input', () => {
      const query = ruleSearch.value.toLocaleLowerCase('it');
      for (const detail of ruleElements.values()) detail.hidden = !detail.textContent.toLocaleLowerCase('it').includes(query);
    });
    container.replaceChildren(header, notice, tabs, treePanel, flatPanel, rulesPanel);

    function selectTab(tab) {
      state.tab = tab;
      treePanel.hidden = tab !== 'schemas'; flatPanel.hidden = tab !== 'fields';
      treeTab.classList.toggle('active', tab === 'schemas'); flatTab.classList.toggle('active', tab === 'fields');
      treeTab.setAttribute('aria-selected', String(tab === 'schemas')); flatTab.setAttribute('aria-selected', String(tab === 'fields'));
      if (tab === 'fields' && !flatPanel.dataset.loaded) return loadFlat();
    }

    function constraintsNode(field) {
      const details = node('div', 'field-constraints muted');
      for (const [name, value] of Object.entries(field.constraints || {})) {
        const item = node('span', 'constraint');
        append(item, node('strong', '', `${name}: `), node('code', '', typeof value === 'object' ? JSON.stringify(value) : String(value)));
        details.append(item);
      }
      return details.childNodes.length ? details : null;
    }

    async function renderFields(host, schema, location, jsonPath, ancestors = new Set(), depth = 0) {
      host.replaceChildren(node('p', 'muted', 'Caricamento dei campi…'));
      try {
        const expanded = await registry.expand(schema, location);
        const fields = await registry.fields(expanded, location);
        if (state.disposed) return;
        const content = document.createDocumentFragment();
        for (const field of fields) {
          const fieldPath = childPath(jsonPath, field.name);
          const complex = field.type === 'object' || field.type === 'array' || field.schema.oneOf || field.schema.anyOf;
          const wrapper = node(complex ? 'details' : 'div', 'field-item');
          const row = node(complex ? 'summary' : 'div', 'field-row');
          const fieldName = node('code', 'field-name mono', field.name);
          append(row, fieldName, badge(field.required ? 'Obbligatorio' : 'Facoltativo', field.required));
          if (field.reference && onNavigate) row.append(button(field.typeLabel, event => navigateReference(field.reference, event), 'schema-reference mono'));
          else row.append(node('span', 'badge mono', field.typeLabel));
          const slot = node('span', 'field-rules'); ruleSlots.add({ host: slot, jsonPath: fieldPath }); addRuleLinks(slot, fieldPath); row.append(slot);
          wrapper.append(row);
          const detail = node('div', 'field-detail');
          if (field.description) detail.append(descriptionNode(field.description));
          const constraints = constraintsNode(field); if (constraints) detail.append(constraints);
          if (field.typology) {
            const typology = onTypology
              ? button(`Valori: ${field.typology.name} →`, () => onTypology(field.typology.name), 'schema-reference')
              : sourceLink(field.typology.path, `Valori: ${field.typology.name} ↗`);
            detail.append(typology);
          }
          if (complex) {
            const nested = node('div', 'nested-fields');
            detail.append(nested);
            let loaded = false;
            listen(wrapper, 'toggle', async () => {
              if (!wrapper.open || loaded) return;
              loaded = true;
              if (depth >= 14) { nested.append(node('p', 'muted', 'Per proseguire apri lo schema collegato.')); return; }
              const next = field.type === 'array' ? field.schema.items : field.rawSchema;
              if (!next) { nested.append(node('p', 'muted', 'Il tipo degli elementi non è specificato.')); return; }
              const nextLocation = registry.location(next, { path: field.path, pointer: field.pointer });
              const reference = next.$ref ? referenceLocation(next.$ref, nextLocation.path) : nextLocation;
              const key = `${reference.path}#${reference.pointer || ''}`;
              if (ancestors.has(key) || field.circular) { nested.append(node('p', 'muted', 'Riferimento ricorsivo: apri lo schema collegato per continuare.')); return; }
              if (field.type === 'array' && !next.$ref && !next.properties && !next.allOf && !next.oneOf && !next.anyOf && !next.items) {
                nested.append(node('p', 'muted', `Elementi: ${schemaType(next)}${next.format ? ` (${next.format})` : ''}`)); return;
              }
              await renderFields(nested, next, nextLocation, field.type === 'array' ? `${fieldPath}[*]` : fieldPath, new Set([...ancestors, key]), depth + 1);
            });
          }
          // Primitive descriptions remain visible without an extra interaction.
          if (complex || detail.childNodes.length) wrapper.append(detail);
          content.append(wrapper);
        }
        for (const keyword of ['oneOf', 'anyOf']) {
          for (const [index, alternative] of (expanded[keyword] || []).entries()) {
            const alternate = node('details', 'schema-block alternative');
            alternate.append(node('summary', 'field-row', `${keyword} · alternativa ${index + 1}`));
            const body = node('div', 'schema-body'); alternate.append(body);
            let loaded = false;
            listen(alternate, 'toggle', async () => {
              if (alternate.open && !loaded) { loaded = true; await renderFields(body, alternative, registry.location(alternative, location), jsonPath, new Set(ancestors), depth + 1); }
            });
            content.append(alternate);
          }
        }
        if (schemaType(expanded) === 'array' && expanded.items && !fields.length) {
          const item = await registry.expand(expanded.items, registry.location(expanded.items, location));
          if (schemaType(item) === 'object') await renderFields(host, expanded.items, registry.location(expanded.items, location), `${jsonPath}[*]`, ancestors, depth + 1);
          else host.replaceChildren(node('p', 'muted', `Array di ${schemaType(item)}`));
          return;
        }
        if (!content.childNodes.length) {
          const info = node('p', 'muted', `Tipo: ${schemaType(expanded)}${expanded.format ? ` · ${expanded.format}` : ''}`);
          content.append(info);
          if (expanded.description) content.append(descriptionNode(expanded.description));
          if (expanded.enum) content.append(node('pre', 'mono', JSON.stringify(expanded.enum, null, 2)));
        }
        host.replaceChildren(content);
      } catch (error) { showError(host, error); }
    }

    const schemaSearch = node('input'); schemaSearch.type = 'search'; schemaSearch.placeholder = 'Cerca uno schema…'; schemaSearch.setAttribute('aria-label', 'Cerca uno schema');
    const schemaTotal = node('p', 'muted', `${entries.length} ${entries.length === 1 ? 'schema' : 'schemi'} nel documento`);
    append(treePanel, schemaSearch, schemaTotal);
    const topBlocks = [];
    for (const entry of entries) {
      const block = node('details', 'schema-block');
      const summary = node('summary', 'schema-summary');
      append(summary, node('span', 'mono', entry.name), badge(schemaType(entry.schema)));
      const body = node('div', 'schema-body');
      append(block, summary, body); treePanel.append(block);
      topBlocks.push({ block, entry });
      let loaded = false;
      listen(block, 'toggle', async () => {
        if (block.open && !loaded) {
          loaded = true;
          await renderFields(body, entry.schema, entry, '$', new Set([`${entry.path}#${entry.pointer}`]));
        }
      });
      if (entry === selectedEntry) block.open = true;
    }
    listen(schemaSearch, 'input', () => {
      const query = schemaSearch.value.toLocaleLowerCase('it');
      let count = 0;
      for (const { block, entry } of topBlocks) {
        block.hidden = !`${entry.name} ${entry.schema.description || ''}`.toLocaleLowerCase('it').includes(query);
        if (!block.hidden) count++;
      }
      schemaTotal.textContent = `${count} di ${entries.length} schemi`;
    });

    const flatControls = node('div', 'toolbar');
    const rootSelect = node('select'); rootSelect.setAttribute('aria-label', 'Schema iniziale per l’elenco campi');
    for (const entry of entries) { const option = node('option', '', entry.name); option.value = entry.name; option.selected = entry === selectedEntry; rootSelect.append(option); }
    const flatSearch = node('input'); flatSearch.type = 'search'; flatSearch.placeholder = 'Cerca campo, tipo o descrizione…'; flatSearch.setAttribute('aria-label', 'Cerca nell’elenco campi');
    const requiredLabel = node('label', 'checkbox-label');
    const requiredCheck = node('input'); requiredCheck.type = 'checkbox'; append(requiredLabel, requiredCheck, document.createTextNode(' Solo obbligatori'));
    exportButton = button('Esporta CSV', () => {
      const blob = new Blob([schemaRowsToCsv(visibleRows())], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = node('a'); link.href = url; link.download = `${String(title || selectedEntry.name).replace(/[^\p{L}\d._-]/gu, '_')}_campi.csv`;
      link.hidden = true; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }); exportButton.disabled = true;
    append(flatControls, rootSelect, flatSearch, requiredLabel, exportButton);
    tableCount = node('p', 'muted');
    const flatWarnings = node('div', 'muted');
    const tableWrap = node('div', 'table-wrap');
    const table = node('table', 'data-table');
    const thead = node('thead'); const headingRow = node('tr');
    for (const label of ['Campo (JSONPath)', 'Tipo', 'Struttura', 'Obbligatorio', 'Descrizione', 'Regole']) headingRow.append(node('th', '', label));
    thead.append(headingRow); tableBody = node('tbody'); append(table, thead, tableBody); tableWrap.append(table);
    append(flatPanel, flatControls, node('p', 'muted', 'L’obbligatorietà si riferisce al contenitore del campo. I figli di un contenitore facoltativo sono richiesti solo quando quel contenitore è presente.'), tableCount, flatWarnings, tableWrap);
    listen(rootSelect, 'change', () => { selectedEntry = entries.find(entry => entry.name === rootSelect.value); return loadFlat(); });
    listen(flatSearch, 'input', () => { state.filter = flatSearch.value.toLocaleLowerCase('it'); renderTable(); });
    listen(requiredCheck, 'change', () => { state.onlyRequired = requiredCheck.checked; renderTable(); });

    function visibleRows() {
      return state.flatRows.filter(row => (!state.onlyRequired || row.required)
        && (!state.filter || `${row.jsonPath} ${row.typeLabel} ${row.description}`.toLocaleLowerCase('it').includes(state.filter)))
        .map(row => ({ ...row, rules: matchingRules(state.rules, row.jsonPath) }));
    }
    function renderTable() {
      if (state.disposed) return;
      const rows = visibleRows();
      tableCount.textContent = `${rows.length} di ${state.flatRows.length} campi`;
      exportButton.disabled = !rows.length;
      const fragment = document.createDocumentFragment();
      for (const row of rows) {
        const tr = node('tr');
        tr.append(node('td', 'mono', row.jsonPath));
        const typeCell = node('td');
        if (row.reference && onNavigate) typeCell.append(button(row.typeLabel, event => navigateReference(row.reference, event), 'schema-reference mono'));
        else typeCell.textContent = row.typeLabel;
        append(tr, typeCell, node('td', '', row.structure));
        const requirement = node('td'); requirement.append(badge(row.required ? 'Sì' : 'No', row.required));
        if (row.required && row.conditional) requirement.append(node('small', 'muted', ' · se presente il contenitore'));
        tr.append(requirement);
        const descriptionCell = node('td'); descriptionCell.append(descriptionNode(row.description));
        if (row.typology && onTypology) descriptionCell.append(button(`Valori: ${row.typology.name}`, () => onTypology(row.typology.name), 'schema-reference'));
        tr.append(descriptionCell);
        const ruleCell = node('td'); addRuleLinks(ruleCell, row.jsonPath); tr.append(ruleCell);
        fragment.append(tr);
      }
      if (!rows.length) { const tr = node('tr'); const td = node('td', 'empty-state', 'Nessun campo corrisponde alla ricerca.'); td.colSpan = 6; tr.append(td); fragment.append(tr); }
      tableBody.replaceChildren(fragment);
    }
    async function loadFlat() {
      const generation = ++flatGeneration;
      exportButton.disabled = true; tableCount.textContent = 'Esplorazione dei campi…';
      tableBody.replaceChildren(); flatWarnings.replaceChildren();
      try {
        const flattened = await flattenSchemaFields(registry, selectedEntry.schema, selectedEntry);
        if (state.disposed || generation !== flatGeneration) return;
        state.flatRows = flattened.rows;
        flatPanel.dataset.loaded = 'true';
        for (const warning of flattened.warnings) flatWarnings.append(node('p', '', warning));
        renderTable();
      } catch (error) {
        if (state.disposed || generation !== flatGeneration) return;
        state.flatRows = []; tableCount.textContent = errorText(error);
        flatWarnings.append(button('Riprova', loadFlat));
      }
    }

    function renderRules(parsed) {
      state.rules = parsed?.rules || [];
      ruleElements.clear(); ruleList.replaceChildren();
      ruleStatus.textContent = state.rules.length
        ? `${state.rules.length} regole. I collegamenti ai campi individuano riferimenti espliciti nelle condizioni DMN; le espressioni non vengono eseguite.`
        : 'Il file DMN non contiene regole tabellari.';
      for (const rule of state.rules) {
        const detail = node('details', 'rule-detail');
        const summary = node('summary');
        append(summary, node('span', 'code-badge', rule.errorCodes?.join(', ') || `Regola ${rule.index}`), node('span', '', rule.description || rule.id));
        detail.append(summary);
        const content = node('div', 'rule-content');
        for (const code of rule.errorCodes || []) {
          const description = errorDescription(errorMap.get(code));
          if (description && description !== rule.description) content.append(descriptionNode(`${code} — ${description}`));
        }
        for (const condition of rule.inputs || []) {
          if (!String(condition.text).trim()) continue;
          append(content, node('strong', '', condition.label || condition.expression || 'Condizione'), node('pre', 'mono', condition.text));
        }
        for (const output of rule.outputs || []) append(content, node('strong', '', output.name || 'Risultato'), node('pre', 'mono', output.text || output.raw || ''));
        for (const warning of rule.warnings || []) content.append(node('p', 'muted', warning));
        detail.append(content); ruleList.append(detail); ruleElements.set(rule.id, detail);
      }
      if (parsed?.sourcePath || parsed?.path) ruleList.append(sourceLink(parsed.sourcePath || parsed.path, 'DMN originale ↗'));
    }
    async function fetchRules() {
      state.rulesReady = false; state.rulesError = ''; ruleStatus.textContent = 'Caricamento delle regole DMN…';
      try {
        const parsed = await loadRules(sheetId);
        if (state.disposed) return;
        if (parsed === null) { state.rules = []; ruleStatus.textContent = 'Nessun file DMN associato a questa scheda.'; ruleList.replaceChildren(); }
        else renderRules(parsed);
      } catch (error) {
        if (state.disposed) return;
        state.rulesError = errorText(error); ruleStatus.textContent = state.rulesError;
        ruleList.replaceChildren(button('Riprova caricamento regole', fetchRules));
      } finally {
        state.rulesReady = true;
        if (!state.disposed) {
          for (const slot of ruleSlots) if (slot.host.isConnected) addRuleLinks(slot.host, slot.jsonPath);
          if (state.tab === 'fields' && flatPanel.dataset.loaded) renderTable();
        }
      }
    }
    if (loadRules) fetchRules().catch(error => showError(ruleStatus, error));
  } catch (error) {
    if (!state.disposed) {
      const panel = node('section', 'panel');
      append(panel, node('h1', '', title || 'Modello dati'), node('p', 'empty-state', errorText(error)));
      container.replaceChildren(panel);
    }
  }
  return cleanup;
}
