/**
 * Read-only DMN decision-table reader.
 *
 * FEEL expressions remain text. This module never executes rules and does not
 * resolve external XML resources. A DOMParser constructor can be injected by a
 * Node test runner; browsers use their native implementation.
 */

const localName = node => node?.localName || String(node?.nodeName || '').split(':').pop();
const attribute = (node, name) => node?.getAttribute?.(name) || '';
const children = (node, name) => Array.from(node?.childNodes || []).filter(
  child => child.nodeType === 1 && (!name || localName(child) === name)
);
const child = (node, name) => children(node, name)[0];
const text = node => node?.textContent || '';
const childText = (node, name) => text(child(node, name));

function descendants(node, name) {
  const found = [];
  for (const element of children(node)) {
    if (localName(element) === name) found.push(element);
    found.push(...descendants(element, name));
  }
  return found;
}

function errorCodesIn(value, found = new Set(), depth = 0) {
  if (depth > 20 || value == null) return found;
  if (Array.isArray(value)) {
    for (const item of value) errorCodesIn(item, found, depth + 1);
  } else if (typeof value === 'object') {
    if (value.idTipologica === 'errori' && typeof value.codice === 'string') {
      found.add(value.codice);
    }
    for (const item of Object.values(value)) {
      if (item && typeof item === 'object') errorCodesIn(item, found, depth + 1);
    }
  } else if (typeof value === 'string' && /^(?:REG|ERR)\d+(?:_[A-Z0-9]+)*$/i.test(value)) {
    found.add(value);
  }
  return found;
}

/**
 * Decode JSON output, including ANAC's JSON-object encoded inside a JSON string.
 * Arbitrary FEEL and other non-JSON values are returned untouched.
 * @param {string} raw Original text from an outputEntry/text element.
 * @returns {{raw:string,value:unknown,errorCodes:string[]}}
 */
export function decodeDmnOutput(raw) {
  if (typeof raw !== 'string') throw new TypeError('L’output DMN deve essere una stringa.');
  let value = raw;
  for (let pass = 0; pass < 2 && typeof value === 'string'; pass++) {
    // The second layer is used only for a serialized object/array. A valid
    // string output such as "42" or "true" must stay a string.
    if (pass > 0 && !/^[\s]*[\[{]/.test(value)) break;
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  return { raw, value, errorCodes: [...errorCodesIn(value)] };
}

function readInput(element, index) {
  const expression = child(element, 'inputExpression');
  return {
    id: attribute(element, 'id'),
    label: attribute(element, 'label') || childText(expression, 'text').trim() || `Input ${index + 1}`,
    expression: childText(expression, 'text'),
    typeRef: attribute(expression, 'typeRef'),
    description: childText(element, 'description').trim(),
    allowedValues: childText(child(element, 'inputValues'), 'text'),
  };
}

function readOutput(element, index) {
  return {
    id: attribute(element, 'id'),
    name: attribute(element, 'name') || attribute(element, 'label') || `Output ${index + 1}`,
    label: attribute(element, 'label'),
    typeRef: attribute(element, 'typeRef'),
    description: childText(element, 'description').trim(),
    allowedValues: childText(child(element, 'outputValues'), 'text'),
  };
}

function readTable(element, decision) {
  const inputs = children(element, 'input').map(readInput);
  const outputs = children(element, 'output').map(readOutput);
  const annotations = children(element, 'annotation').map((item, index) => ({
    name: attribute(item, 'name') || `Annotazione ${index + 1}`,
  }));
  const table = {
    id: attribute(element, 'id'),
    decisionId: decision.id,
    decisionName: decision.name,
    hitPolicy: attribute(element, 'hitPolicy') || 'UNIQUE',
    aggregation: attribute(element, 'aggregation'),
    preferredOrientation: attribute(element, 'preferredOrientation'),
    inputs,
    outputs,
    annotations,
    rules: [],
  };

  table.rules = children(element, 'rule').map((rule, index) => {
    const inputEntries = children(rule, 'inputEntry').map((entry, column) => ({
      id: attribute(entry, 'id'),
      inputId: inputs[column]?.id || '',
      label: inputs[column]?.label || `Input ${column + 1}`,
      expression: inputs[column]?.expression || '',
      typeRef: inputs[column]?.typeRef || '',
      text: childText(entry, 'text'),
    }));
    const outputEntries = children(rule, 'outputEntry').map((entry, column) => {
      const source = childText(entry, 'text');
      return {
        id: attribute(entry, 'id'),
        outputId: outputs[column]?.id || '',
        name: outputs[column]?.name || `Output ${column + 1}`,
        typeRef: outputs[column]?.typeRef || '',
        text: source,
        ...decodeDmnOutput(source),
      };
    });
    const warnings = [];
    if (inputEntries.length !== inputs.length) warnings.push('Il numero di condizioni non corrisponde al numero di colonne di input.');
    if (outputEntries.length !== outputs.length) warnings.push('Il numero di risultati non corrisponde al numero di colonne di output.');
    return {
      id: attribute(rule, 'id'),
      index: index + 1,
      decisionId: decision.id,
      decisionName: decision.name,
      tableId: table.id,
      description: childText(rule, 'description').trim(),
      inputs: inputEntries,
      outputs: outputEntries,
      errorCodes: [...new Set(outputEntries.flatMap(entry => entry.errorCodes))],
      annotations: children(rule, 'annotationEntry').map((entry, column) => ({
        name: annotations[column]?.name || `Annotazione ${column + 1}`,
        text: childText(entry, 'text'),
      })),
      warnings,
    };
  });
  return table;
}

/**
 * Parse all decision tables without evaluating their FEEL expressions.
 * Returned arrays preserve document order. Top-level tables/rules also provide
 * flattened access for search, while decisions retain the original hierarchy.
 *
 * @param {string} xml DMN XML document.
 * @param {typeof DOMParser} [DOMParserClass=globalThis.DOMParser]
 */
export function parseDmn(xml, DOMParserClass = globalThis.DOMParser) {
  if (typeof xml !== 'string' || !xml.trim()) {
    throw new Error('Il documento DMN è vuoto o non è un testo XML.');
  }
  if (typeof DOMParserClass !== 'function') {
    throw new Error('DOMParser non disponibile: fornire un parser XML compatibile.');
  }
  // DMN uses XML schemas/namespaces and needs no DTD or external entities.
  if (/<!DOCTYPE\s/i.test(xml)) throw new Error('I documenti DMN con dichiarazioni DOCTYPE non sono supportati.');
  let document;
  try {
    document = new DOMParserClass().parseFromString(xml, 'application/xml');
  } catch (error) {
    throw new Error(`XML DMN non valido: ${error?.message || 'impossibile leggere il documento'}`);
  }
  const root = document?.documentElement;
  const parseErrors = root ? [root, ...descendants(root, 'parsererror')].filter(node => localName(node) === 'parsererror') : [];
  if (!root || parseErrors.length) {
    const detail = text(parseErrors[0]).trim().slice(0, 300);
    throw new Error(`XML DMN non valido${detail ? `: ${detail}` : '.'}`);
  }
  if (localName(root) !== 'definitions') {
    throw new Error('Documento DMN non valido: manca l’elemento definitions.');
  }

  const decisions = descendants(root, 'decision').map(element => {
    const decision = {
      id: attribute(element, 'id'),
      name: attribute(element, 'name') || attribute(element, 'id'),
      description: childText(element, 'description').trim(),
      requirements: children(element, 'informationRequirement').flatMap(requirement =>
        children(requirement).filter(item => ['requiredInput', 'requiredDecision'].includes(localName(item))).map(item => ({
          type: localName(item),
          href: attribute(item, 'href'),
        }))),
      tables: [],
      inputs: [],
      outputs: [],
      rules: [],
      literalExpression: childText(child(element, 'literalExpression'), 'text'),
    };
    decision.tables = descendants(element, 'decisionTable').map(table => readTable(table, decision));
    decision.inputs = decision.tables.flatMap(table => table.inputs);
    decision.outputs = decision.tables.flatMap(table => table.outputs);
    decision.rules = decision.tables.flatMap(table => table.rules);
    return decision;
  });
  return {
    id: attribute(root, 'id'),
    name: attribute(root, 'name'),
    namespace: attribute(root, 'namespace'),
    modelNamespace: root.namespaceURI || '',
    inputData: children(root, 'inputData').map(element => ({
      id: attribute(element, 'id'),
      name: attribute(element, 'name'),
      description: childText(element, 'description').trim(),
    })),
    decisions,
    tables: decisions.flatMap(decision => decision.tables),
    rules: decisions.flatMap(decision => decision.rules),
  };
}
