/**
 * Read the ANAC chronology workbook in the browser. Data is supplied at runtime;
 * this module contains no copy of the workbook or of its records.
 */
export const TERMINAL_CODE = 'STATO FINALE';

const text = value => value == null ? '' : String(value).trim();
const compare = (a, b) => String(a).localeCompare(String(b), 'it', { numeric: true });
const FLOW_ID = /^\d+(?:_\d+)*$/;

/** Preserve invalid tokens: a numeric cell such as 120.112 is not two flows. */
export function parseFlowExpression(raw) {
  const expression = text(raw);
  const include = new Set();
  const exclude = new Set();
  const invalid = [];
  let wildcard = false;
  for (const token of expression.split(/[,;\r\n]+/).map(x => x.trim()).filter(Boolean)) {
    if (token === '*') {
      wildcard = true;
      continue;
    }
    const negated = token.startsWith('!');
    const identifier = negated ? token.slice(1).trim() : token;
    if (!FLOW_ID.test(identifier)) invalid.push(token);
    else (negated ? exclude : include).add(identifier);
  }
  return {
    raw: raw ?? null,
    expression,
    wildcard,
    include: [...include].sort(compare),
    exclude: [...exclude].sort(compare),
    invalid,
    empty: expression === '',
  };
}

export function matchesFlow(expression, flow) {
  if (flow == null || text(flow) === '' || flow === '*') return true;
  const id = text(flow);
  if (!FLOW_ID.test(id)) return false;
  const parsed = expression && typeof expression === 'object' && 'wildcard' in expression
    ? expression : parseFlowExpression(expression);
  if (parsed.exclude.includes(id)) return false;
  return parsed.wildcard || parsed.include.includes(id);
}

/** Excel's default epoch includes the fictitious 1900-02-29; do not emit it. */
export function excelDateToISO(serial, date1904 = false) {
  if (!Number.isFinite(serial) || serial < 0 || (!date1904 && Math.floor(serial) === 60)) return null;
  const day = Math.floor(serial);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const timestamp = epoch + (day - (!date1904 && day > 60 ? 1 : 0)) * 86400000;
  const date = new Date(timestamp);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString().slice(0, 10);
}

function normalizedDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === 'number') return excelDateToISO(value);
  const source = text(value);
  let candidate = source.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/)?.[1];
  if (!candidate) {
    const match = source.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (match) candidate = `${match[3]}-${match[2]}-${match[1]}`;
  }
  if (!candidate) return null;
  const date = new Date(`${candidate}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === candidate ? candidate : null;
}

function successors(raw) {
  const allowed = new Set();
  const excluded = new Set();
  for (const item of text(raw).split(/[,;\r\n]+/).map(x => x.trim()).filter(Boolean)) {
    if (item.startsWith('!')) excluded.add(item.slice(1).trim().toUpperCase());
    else allowed.add(item.toUpperCase());
  }
  for (const code of excluded) allowed.delete(code);
  return { allowed: [...allowed], excluded: [...excluded] };
}

function diagnostic(code, message, record, field, raw) {
  return { code, message, row: record.sourceRow, scheda: record.code, field, raw: raw ?? null };
}

/**
 * Nodes represent codes; nodes[].versions preserves every workbook row.
 * Transitions carry source-version metadata, so old/new versions are never
 * silently overwritten. A missing successor is represented explicitly.
 */
export function normalizeOrchestratorRows(input) {
  const rows = Array.isArray(input) ? input : input?.rows;
  if (!Array.isArray(rows)) throw new TypeError('Sono richieste le righe dell’orchestratore.');
  const records = [];
  const nodesByCode = new Map();
  const transitionsByPair = new Map();
  const diagnostics = [];
  const flows = new Set();

  rows.forEach((row, index) => {
    const code = text(row.schedaCodice).toUpperCase();
    if (!code) return;
    const next = successors(row.schedaSuccessiva);
    const sourceRow = row.__rowNumber ?? index + 3;
    const version = text(row.schedaVersione) || null;
    const record = {
      id: `${code}@${version ?? ''}#${sourceRow}`,
      code, version, sourceRow,
      family: text(row['Cod Famiglie di funzionalità']),
      area: text(row['Cod Area Funzionale']),
      sector: text(row['Settore-regime']),
      phase: text(row.fase),
      event: text(row.evento),
      description: text(row.schedaDescrizione),
      normative: text(row.schedaNormativa),
      nextCodes: next.allowed,
      excludedNextCodes: next.excluded,
      terminal: next.allowed.includes(TERMINAL_CODE),
      flow: parseFlowExpression(row.flussoAppartenenza),
      flowOut: parseFlowExpression(row.flussoUscita),
      validFrom: normalizedDate(row.dataInizio),
      validTo: normalizedDate(row.dataFine),
      validityKnown: true,
      raw: { ...row },
    };
    for (const [field, parsed] of [['flussoAppartenenza', record.flow], ['flussoUscita', record.flowOut]]) {
      for (const id of [...parsed.include, ...parsed.exclude]) flows.add(id);
      if (parsed.invalid.length) diagnostics.push(diagnostic(
        'ambiguous-flow',
        `Valore di flusso non interpretabile senza correzioni: ${parsed.invalid.join(', ')}.`,
        record, field, row[field],
      ));
    }
    for (const [field, normalized] of [['dataInizio', record.validFrom], ['dataFine', record.validTo]]) {
      if (text(row[field]) && !normalized) {
        record.validityKnown = false;
        diagnostics.push(diagnostic('invalid-date', 'Data di validità non interpretabile.', record, field, row[field]));
      }
    }
    if (record.validFrom && record.validTo && record.validFrom > record.validTo) {
      record.validityKnown = false;
      diagnostics.push(diagnostic('invalid-validity', 'La data iniziale è successiva alla data finale.', record, 'dataFine', row.dataFine));
    }
    records.push(record);
    if (!nodesByCode.has(code)) nodesByCode.set(code, { id: code, code, label: code, kind: 'scheda', versions: [] });
    nodesByCode.get(code).versions.push(record);
    for (const target of next.allowed) {
      const key = `${code}\u0000${target}`;
      if (!transitionsByPair.has(key)) transitionsByPair.set(key, {
        id: `${code}→${target}`, source: code, target, terminal: target === TERMINAL_CODE, versions: [],
      });
      transitionsByPair.get(key).versions.push({
        sourceVersionId: record.id,
        sourceVersion: version,
        sourceRow,
        validFrom: record.validFrom,
        validTo: record.validTo,
        flow: record.flow,
        flowOut: record.flowOut,
      });
    }
  });

  for (const transition of transitionsByPair.values()) {
    if (nodesByCode.has(transition.target)) continue;
    const terminal = transition.target === TERMINAL_CODE;
    nodesByCode.set(transition.target, {
      id: transition.target, code: transition.target,
      label: terminal ? 'Stato finale' : transition.target,
      kind: terminal ? 'terminal' : 'missing', versions: [],
    });
    if (!terminal) diagnostics.push({
      code: 'missing-successor', message: `Scheda successiva non presente nel foglio: ${transition.target}.`,
      scheda: transition.source, target: transition.target,
    });
  }
  for (const node of nodesByCode.values()) {
    node.versions.sort((a, b) => compare(a.version ?? '', b.version ?? '') || compare(a.validFrom ?? '', b.validFrom ?? '') || a.sourceRow - b.sourceRow);
    Object.assign(node, summary(node.versions));
  }
  return {
    nodes: [...nodesByCode.values()],
    transitions: [...transitionsByPair.values()],
    records,
    flows: [...flows].sort(compare),
    diagnostics,
  };
}

function summary(versions) {
  const latest = versions.at(-1);
  return latest ? { description: latest.description, family: latest.family, phase: latest.phase, sector: latest.sector } : {};
}

function overlaps(a, b) {
  return (!a.validTo || !b.validFrom || a.validTo >= b.validFrom)
    && (!b.validTo || !a.validFrom || b.validTo >= a.validFrom);
}

/** A date is optional; without one all recorded versions remain visible. */
export function filterOrchestratorGraph(graph, { flow = null, date = null } = {}) {
  const selectedDate = date == null || date === '' ? null : normalizedDate(date);
  if (date != null && date !== '' && !selectedDate) throw new RangeError('Data di filtro non valida.');
  const active = new Map();
  const versionIds = new Set();
  for (const node of graph.nodes) {
    if (node.kind !== 'scheda') continue;
    const versions = node.versions.filter(version => matchesFlow(version.flow, flow)
      && (!selectedDate || (version.validityKnown
        && (!version.validFrom || version.validFrom <= selectedDate)
        && (!version.validTo || version.validTo >= selectedDate))));
    if (versions.length) {
      active.set(node.id, { ...node, ...summary(versions), versions });
      versions.forEach(version => versionIds.add(version.id));
    }
  }
  const extras = new Map(graph.nodes.filter(node => node.kind !== 'scheda').map(node => [node.id, node]));
  const transitions = [];
  for (const edge of graph.transitions) {
    const target = active.get(edge.target) || extras.get(edge.target);
    if (!active.has(edge.source) || !target) continue;
    const versions = edge.versions.filter(version => versionIds.has(version.sourceVersionId)
      && (target.kind !== 'scheda' || target.versions.some(targetVersion => overlaps(version, targetVersion))));
    if (!versions.length) continue;
    transitions.push({ ...edge, versions });
    if (extras.has(edge.target)) active.set(edge.target, target);
  }
  return {
    ...graph,
    nodes: [...active.values()], transitions,
    records: graph.records.filter(record => versionIds.has(record.id)),
    selection: { flow, date: selectedDate },
  };
}

function descendants(node, name) {
  return Array.from(node.getElementsByTagNameNS('*', name));
}

function xmlReader(Parser) {
  if (!Parser) throw new Error('DOMParser non disponibile per leggere il file XLSX.');
  const parser = typeof Parser === 'function' ? new Parser() : Parser;
  return (source, name) => {
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error(`Dichiarazioni XML non supportate in ${name}.`);
    const doc = parser.parseFromString(source, 'application/xml');
    if (descendants(doc, 'parsererror').length) throw new Error(`XML non valido in ${name}.`);
    return doc;
  };
}

function packagePath(target, base = 'xl') {
  if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.includes('\\')) throw new Error('Riferimento XLSX esterno non supportato.');
  const parts = (target.startsWith('/') ? target.slice(1) : `${base}/${target}`).split('/');
  const normalized = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!normalized.length) throw new Error('Percorso XLSX non valido.');
      normalized.pop();
    } else normalized.push(part);
  }
  return normalized.join('/');
}

async function entryText(zip, path, required = true) {
  let entry = typeof zip.file === 'function' ? zip.file(path) : zip instanceof Map ? zip.get(path) : zip[path];
  entry = await entry;
  if (entry == null) {
    if (required) throw new Error(`Parte XLSX mancante: ${path}.`);
    return null;
  }
  if (typeof entry.async === 'function') return entry.async('string');
  if (typeof entry === 'string') return entry;
  if (entry instanceof ArrayBuffer || ArrayBuffer.isView(entry)) return new TextDecoder().decode(entry);
  throw new TypeError(`Parte XLSX non leggibile: ${path}.`);
}

function columnIndex(reference) {
  const letters = reference.match(/^[A-Z]+/i)?.[0].toUpperCase();
  if (!letters) throw new Error(`Riferimento di cella non valido: ${reference}.`);
  let column = 0;
  for (const character of letters) column = column * 26 + character.charCodeAt(0) - 64;
  return column - 1;
}

function richText(node) {
  return descendants(node, 't').filter(element => {
    for (let parent = element.parentNode; parent && parent !== node; parent = parent.parentNode) {
      if (parent.localName === 'rPh') return false;
    }
    return true;
  }).map(element => element.textContent).join('');
}

/**
 * unzip may be JSZip itself, JSZip.loadAsync, or an async function returning a
 * Map/object of XML strings. DOMParser can be injected by a test harness.
 */
export async function parseOrchestratorXlsx(arrayBuffer, options = {}) {
  const unzip = options.unzip ?? globalThis.JSZip;
  if (!unzip) throw new Error('JSZip non disponibile per aprire il file XLSX.');
  const zip = typeof unzip.loadAsync === 'function' ? await unzip.loadAsync(arrayBuffer)
    : typeof unzip === 'function' ? await unzip(arrayBuffer) : null;
  if (!zip) throw new TypeError('L’adattatore unzip non ha restituito un archivio XLSX.');
  const readXml = xmlReader(options.DOMParser ?? globalThis.DOMParser);
  const workbook = readXml(await entryText(zip, 'xl/workbook.xml'), 'xl/workbook.xml');
  const relationships = readXml(await entryText(zip, 'xl/_rels/workbook.xml.rels'), 'xl/_rels/workbook.xml.rels');
  const relationList = descendants(relationships, 'Relationship');
  const sheets = descendants(workbook, 'sheet');
  const sheet = options.sheetName ? sheets.find(item => item.getAttribute('name') === options.sheetName) : sheets[0];
  if (!sheet) throw new Error('Foglio dell’orchestratore non trovato.');
  const relationshipId = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id');
  const relation = relationList.find(item => item.getAttribute('Id') === relationshipId);
  if (!relation || relation.getAttribute('TargetMode') === 'External') throw new Error('Relazione del foglio XLSX non valida.');
  const sheetPath = packagePath(relation.getAttribute('Target'));
  const sharedRelation = relationList.find(item => item.getAttribute('Type')?.endsWith('/sharedStrings'));
  const sharedPath = sharedRelation ? packagePath(sharedRelation.getAttribute('Target')) : 'xl/sharedStrings.xml';
  const [sheetSource, stringsSource] = await Promise.all([entryText(zip, sheetPath), entryText(zip, sharedPath, false)]);
  const sharedStrings = stringsSource ? descendants(readXml(stringsSource, sharedPath), 'si').map(richText) : [];
  const worksheet = readXml(sheetSource, sheetPath);
  const date1904 = ['1', 'true'].includes(descendants(workbook, 'workbookPr')[0]?.getAttribute('date1904'));
  const sheetData = descendants(worksheet, 'sheetData')[0];
  if (!sheetData) throw new Error('Dati del foglio XLSX mancanti.');
  const matrix = new Map();
  const parsingDiagnostics = [];
  let previousRow = 0;
  for (const xmlRow of descendants(sheetData, 'row')) {
    const number = Number(xmlRow.getAttribute('r')) || previousRow + 1;
    previousRow = number;
    const values = [];
    let previousColumn = -1;
    for (const cell of descendants(xmlRow, 'c')) {
      const reference = cell.getAttribute('r');
      const column = reference ? columnIndex(reference) : previousColumn + 1;
      previousColumn = column;
      const type = cell.getAttribute('t');
      const value = descendants(cell, 'v')[0]?.textContent ?? null;
      let parsed = value;
      if (type === 'inlineStr') parsed = richText(cell);
      else if (type === 's') {
        const index = Number(value);
        if (value == null || !Number.isInteger(index) || index < 0 || index >= sharedStrings.length) throw new Error(`Stringa condivisa XLSX non valida nella cella ${reference}.`);
        parsed = sharedStrings[index];
      } else if (type === 'b') parsed = value === '1';
      else if (value != null && value !== '' && (!type || type === 'n')) {
        parsed = Number(value);
        if (!Number.isFinite(parsed)) throw new Error(`Valore numerico XLSX non valido nella cella ${reference}.`);
      }
      if (type === 'e' || (value == null && descendants(cell, 'f').length)) parsingDiagnostics.push({
        code: type === 'e' ? 'excel-cell-error' : 'uncached-formula',
        message: type === 'e' ? `Errore Excel nella cella ${reference}: ${value}.` : `Formula senza valore memorizzato nella cella ${reference}.`,
        row: number, cell: reference, raw: value,
      });
      values[column] = parsed;
    }
    matrix.set(number, values);
  }
  const headerRow = options.headerRow ?? 1;
  const headers = (matrix.get(headerRow) || []).map(value => text(value) || null);
  if (!headers.includes('schedaCodice') || !headers.includes('schedaSuccessiva')) throw new Error('Il foglio non contiene le colonne dell’orchestratore ANAC.');
  const headerDescriptions = {};
  const descriptions = matrix.get(headerRow + 1) || [];
  headers.forEach((header, index) => { if (header) headerDescriptions[header] = descriptions[index] ?? null; });
  const rows = [];
  for (const [number, values] of matrix) {
    if (number < (options.dataStartRow ?? headerRow + 2)) continue;
    const row = { __rowNumber: number };
    headers.forEach((header, index) => { if (header) row[header] = values[index] ?? null; });
    if (!text(row.schedaCodice)) continue;
    for (const field of ['dataInizio', 'dataFine']) {
      if (typeof row[field] === 'number') {
        row.__rawValues = { ...row.__rawValues, [field]: row[field] };
        const converted = excelDateToISO(row[field], date1904);
        if (converted) row[field] = converted;
      }
    }
    rows.push(row);
  }
  const graph = normalizeOrchestratorRows(rows);
  return {
    ...graph, rows, headers, headerDescriptions,
    sheetName: sheet.getAttribute('name'), sheetPath,
    diagnostics: [...parsingDiagnostics, ...graph.diagnostics],
  };
}
