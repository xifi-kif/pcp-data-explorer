/**
 * Catalog metadata is derived from the live ANAC repository tree and code list.
 * No ANAC records are embedded in this module.
 */
const SHEET_DIR = 'docs/modello-dati/schede/';
const RULE_DIR = 'docs/modello-dati/regole/';
const TYPOLOGY_DIR = 'docs/modello-dati/tipologiche/';
const collator = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });

/** Normalize ANAC filename notation (A1.29) to catalog notation (A1_29). */
export function normalizeCode(value) {
  return String(value ?? '').trim().replace(/\./g, '_');
}

/** Keep version punctuation separate from the scheda code. */
export function splitVersion(value) {
  const match = String(value).match(/^(.*?)_v(\d+(?:\.\d+)*)$/i);
  return match
    ? { code: normalizeCode(match[1]), version: match[2] }
    : { code: normalizeCode(value), version: null };
}

export function familyOf(code) {
  return String(code).match(/^[A-Z]+/i)?.[0].toUpperCase() || String(code);
}

/** Safely select the Italian label from a typological record. */
export function italianDescription(record) {
  const value = record?.descrizione;
  if (typeof value === 'string') return value;
  return value?.it || value?.en || '';
}

/**
 * @param {Array<{path:string,type?:string,size?:number,sha?:string}>|{tree:Array}} entries
 * @param {Array<{codice:string,descrizione:object|string}>} codeRecords
 * @returns {{sheets:Array,typologies:Array,rules:Array}}
 *
 * A sheet has {id,code,version,family,description,path,fileName,rulePath}.
 * `id` uniquely identifies a file, including historical versions, whereas
 * `code` corresponds to the official code list/orchestrator.
 */
export function buildCatalog(entries, codeRecords = []) {
  const tree = Array.isArray(entries) ? entries : entries?.tree;
  if (!Array.isArray(tree)) throw new TypeError('Elenco dei file ANAC non valido.');
  if (!Array.isArray(codeRecords)) throw new TypeError('Catalogo dei codici scheda non valido.');
  const descriptions = new Map(codeRecords.map(record => [normalizeCode(record.codice), record]));
  const files = tree.filter(entry => (!entry.type || entry.type === 'blob') && typeof entry.path === 'string');
  const rules = files.filter(entry => entry.path.startsWith(RULE_DIR) && /\.dmn$/i.test(entry.path)).map(entry => {
    const fileName = entry.path.slice(RULE_DIR.length);
    const { code, version } = splitVersion(fileName.replace(/\.dmn$/i, ''));
    return { ...entry, id: version ? `${code}_v${version}` : code, code, version, fileName, family: familyOf(code) };
  }).sort((a, b) => collator.compare(a.id, b.id));
  const rulesById = new Map(rules.map(rule => [rule.id, rule.path]));
  const sheets = files.filter(entry => entry.path.startsWith(SHEET_DIR)
    && /\/modello-dati-schede-.+\.ya?ml$/i.test(entry.path)
    && !/\/modello-dati-schede-dati-comuni\.ya?ml$/i.test(entry.path)).map(entry => {
    const fileName = entry.path.slice(SHEET_DIR.length);
    const stem = fileName.replace(/^modello-dati-schede-/, '').replace(/\.ya?ml$/i, '');
    const { code, version } = splitVersion(stem);
    const id = version ? `${code}_v${version}` : code;
    const official = descriptions.get(code);
    return {
      ...entry, id, code, version, fileName, family: familyOf(code),
      description: italianDescription(official) || `Scheda ${code}`,
      hasCatalogDescription: !!italianDescription(official),
      validFrom: official?.dataInizio ?? null,
      validUntil: official?.dataFine ?? null,
      rulePath: rulesById.get(id) || rulesById.get(code) || null,
    };
  }).sort((a, b) => collator.compare(a.code, b.code) || collator.compare(a.version || '', b.version || ''));
  const typologies = files.filter(entry => entry.path.startsWith(TYPOLOGY_DIR) && /\.json$/i.test(entry.path)).map(entry => {
    const fileName = entry.path.slice(TYPOLOGY_DIR.length);
    return { ...entry, id: fileName.replace(/\.json$/i, ''), name: fileName.replace(/\.json$/i, ''), fileName };
  }).sort((a, b) => collator.compare(a.id, b.id));
  return { sheets, typologies, rules };
}

/** Match either a file-specific ID or a code; prefer the newest version. */
export function findSheet(sheets, id) {
  const direct = sheets.find(sheet => sheet.id === id);
  if (direct) return direct;
  const matches = sheets.filter(sheet => sheet.code === normalizeCode(id));
  return matches.sort((a, b) => collator.compare(b.version || '', a.version || ''))[0] || null;
}

/** Family groupings use codes, not translated descriptions. */
export function groupSheets(sheets) {
  const groups = new Map();
  for (const sheet of sheets) {
    if (!groups.has(sheet.family)) groups.set(sheet.family, []);
    groups.get(sheet.family).push(sheet);
  }
  return [...groups].sort(([a], [b]) => collator.compare(a, b));
}
