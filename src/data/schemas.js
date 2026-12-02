/** OpenAPI schema inspection. This module does not execute or validate inputs. */
const RAW_BASE = 'https://raw.githubusercontent.com/anticorruzione/npa/main/';
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const objectSchema = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pointerEscape = value => String(value).replace(/~/g, '~0').replace(/\//g, '~1');

export function normalizeRepositoryPath(path) {
  const parts = [];
  for (const part of String(path).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error('Il riferimento esce dal repository ANAC.');
      parts.pop();
    } else parts.push(part);
  }
  if (!parts.length) throw new Error('Percorso del modello dati mancante.');
  return parts.join('/');
}

/** Resolve ANAC absolute URLs, relative paths and JSON Pointer fragments. */
export function referenceLocation(ref, fromPath) {
  if (typeof ref !== 'string' || !ref) throw new Error('Riferimento dello schema non valido.');
  const originPath = normalizeRepositoryPath(fromPath);
  const url = new URL(ref, RAW_BASE + originPath);
  let path;
  if (url.protocol === 'https:' && url.hostname === 'raw.githubusercontent.com') {
    const match = url.pathname.match(/^\/anticorruzione\/npa\/[^/]+\/(.+)$/);
    if (match) path = match[1];
  } else if (url.protocol === 'https:' && url.hostname === 'github.com') {
    const match = url.pathname.match(/^\/anticorruzione\/npa\/(?:blob|raw)\/[^/]+\/(.+)$/);
    if (match) path = match[1];
  }
  if (!path) throw new Error('Il riferimento non appartiene al repository ANAC supportato.');
  const pointer = decodeURIComponent(url.hash.slice(1));
  if (pointer && !pointer.startsWith('/')) throw new Error(`Frammento OpenAPI non supportato: ${pointer}`);
  return { path: normalizeRepositoryPath(decodeURIComponent(path)), pointer,
    name: pointer ? pointer.split('/').at(-1).replace(/~1/g, '/').replace(/~0/g, '~') : '' };
}

function valueAtPointer(document, pointer) {
  let value = document;
  for (const token of pointer ? pointer.slice(1).split('/') : []) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (value === null || typeof value !== 'object' || !has(value, key)) {
      throw new Error(`Schema non trovato: #${pointer}`);
    }
    value = value[key];
  }
  return value;
}

function union(left = [], right = []) { return [...new Set([...left, ...right])]; }

/**
 * Project conjunctions for a field browser. The original allOf stays present,
 * so constraints which cannot be flattened without loss remain inspectable.
 */
function mergeProjection(left, right) {
  if (!objectSchema(left)) return right;
  if (!objectSchema(right)) return left;
  const result = { ...left, ...right };
  if (left.properties || right.properties) {
    result.properties = { ...(left.properties || {}) };
    for (const [name, schema] of Object.entries(right.properties || {})) {
      const previous = result.properties[name];
      // Repeated fields are simultaneous constraints, not last-write-wins.
      Object.defineProperty(result.properties, name, { value: previous && previous !== schema
        ? { allOf: [previous, schema] } : schema, enumerable: true, configurable: true, writable: true });
    }
  }
  if (left.required || right.required) result.required = union(left.required, right.required);
  if (left.additionalProperties === false || right.additionalProperties === false) result.additionalProperties = false;
  for (const key of ['minimum', 'minLength', 'minItems', 'minProperties']) {
    if (typeof left[key] === 'number' && typeof right[key] === 'number') result[key] = Math.max(left[key], right[key]);
  }
  for (const key of ['maximum', 'maxLength', 'maxItems', 'maxProperties']) {
    if (typeof left[key] === 'number' && typeof right[key] === 'number') result[key] = Math.min(left[key], right[key]);
  }
  if (left.enum && right.enum) result.enum = left.enum.filter(value => right.enum.some(item => JSON.stringify(item) === JSON.stringify(value)));
  if (left.type && right.type && left.type !== right.type) delete result.type;
  return result;
}

export function schemaType(schema) {
  if (schema === true || schema === false) return 'boolean-schema';
  if (!schema) return 'unknown';
  if (schema.type) return Array.isArray(schema.type) ? schema.type.join(' | ') : schema.type;
  if (schema.properties) return 'object';
  if (schema.items) return 'array';
  if (schema.oneOf) return 'oneOf';
  if (schema.anyOf) return 'anyOf';
  if (schema.enum) return 'enum';
  if (schema.$ref) return 'reference';
  return 'unknown';
}

/** Extract an explicitly linked typological JSON list, never guess its name. */
export function typologyFromSchema(schema) {
  const description = String(schema?.description || '');
  const match = description.match(/https:\/\/raw\.githubusercontent\.com\/anticorruzione\/npa\/[^/]+\/docs\/modello-dati\/tipologiche\/([^\s)\]]+\.json)/i);
  if (!match) return null;
  const name = decodeURIComponent(match[1]).replace(/\.json$/i, '');
  return { name, path: `docs/modello-dati/tipologiche/${decodeURIComponent(match[1])}` };
}

/**
 * @example
 * const registry = new SchemaRegistry(source, {parseYaml: yaml.load});
 * const document = await registry.load(path);
 * const rows = await registry.fields(document.components.schemas.SchedaAD3Type, {path});
 *
 * source.readText(path) must fetch the selected revision. Clear this registry
 * after changing source revisions. `resolve` returns schema + source location;
 * `expand` returns a display projection of refs/allOf; `fields` reports each
 * immediate field's requirement, primitive/complex type, constraints and link.
 */
export class SchemaRegistry {
  constructor(source, { parseYaml }) {
    if (typeof parseYaml !== 'function') throw new TypeError('È necessario un parser YAML.');
    this.source = source;
    this.parseYaml = parseYaml;
    this.documents = new Map();
    this.locations = new WeakMap();
  }

  clear() { this.documents.clear(); this.locations = new WeakMap(); }

  async load(path) {
    path = normalizeRepositoryPath(path);
    if (!this.documents.has(path)) {
      const pending = Promise.resolve().then(() => this.source.readText(path)).then(text => {
        const document = this.parseYaml(text);
        if (!objectSchema(document)) throw new Error(`Documento OpenAPI non valido: ${path}`);
        const seen = new WeakSet();
        const visit = (value, pointer) => {
          if (!value || typeof value !== 'object' || seen.has(value)) return;
          seen.add(value);
          this.locations.set(value, { path, pointer, name: pointer.split('/').at(-1) || '' });
          for (const [key, child] of Object.entries(value)) visit(child, `${pointer}/${pointerEscape(key)}`);
        };
        visit(document, '');
        return document;
      }).catch(error => { this.documents.delete(path); throw error; });
      this.documents.set(path, pending);
    }
    return this.documents.get(path);
  }

  async resolve(ref, fromPath) {
    const location = referenceLocation(ref, fromPath);
    const document = await this.load(location.path);
    return { schema: valueAtPointer(document, location.pointer), ...location };
  }

  location(schema, fallback = {}) { return this.locations.get(schema) || fallback; }

  async schemaEntries(path) {
    const document = await this.load(path);
    return Object.entries(document.components?.schemas || {}).map(([name, schema]) => ({
      name, schema, path, pointer: `/components/schemas/${pointerEscape(name)}`,
    }));
  }

  async expand(schema, options = {}) {
    if (typeof options === 'string') options = { path: options };
    const location = this.location(schema, options);
    if (!location.path) throw new Error('Percorso di origine dello schema mancante.');
    return this._expand(schema, location, new Set(), 0);
  }

  async _expand(schema, location, chain, depth) {
    if (!objectSchema(schema)) return schema;
    location = this.location(schema, location);
    if (depth > 48) return { ...schema, 'x-explorer-cycle': true };
    let result = {};
    if (schema.$ref) {
      const target = await this.resolve(schema.$ref, location.path);
      const identity = `${target.path}#${target.pointer}`;
      if (chain.has(identity)) return { ...schema, 'x-explorer-cycle': true };
      result = await this._expand(target.schema, target, new Set([...chain, identity]), depth + 1);
    }
    if (Array.isArray(schema.allOf)) {
      for (const part of schema.allOf) {
        result = mergeProjection(result, await this._expand(part, location, new Set(chain), depth + 1));
      }
    }
    // Keep source allOf, oneOf and anyOf; do not make alternatives all required.
    const expanded = mergeProjection(result, schema);
    this.locations.set(expanded, location);
    return expanded;
  }

  async fields(schema, options = {}) {
    if (typeof options === 'string') options = { path: options };
    const parentLocation = this.location(schema, options);
    const expanded = await this.expand(schema, options);
    const required = new Set(expanded?.required || []);
    return Promise.all(Object.entries(expanded?.properties || {}).map(async ([name, rawSchema]) => {
      const origin = this.location(rawSchema, parentLocation);
      const field = await this.expand(rawSchema, origin);
      const type = schemaType(field);
      let reference = null;
      const rawRef = rawSchema?.$ref || (type === 'array' ? rawSchema?.items?.$ref : null);
      if (rawRef) reference = referenceLocation(rawRef, this.location(rawSchema?.items || rawSchema, origin).path);
      const itemType = type === 'array' ? schemaType(field.items) : null;
      const constraints = {};
      for (const key of ['format', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
        'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'nullable', 'default', 'example', 'enum', 'readOnly', 'writeOnly']) {
        if (has(field, key)) constraints[key] = field[key];
      }
      return {
        name, required: required.has(name), schema: field, rawSchema, type,
        typeLabel: type === 'array' ? `array<${reference?.name || itemType}>` : reference?.name || type,
        description: field.description || '', reference, ref: rawRef || null,
        path: origin.path, pointer: origin.pointer || '', constraints,
        typology: typologyFromSchema(field), circular: !!field['x-explorer-cycle'],
      };
    }));
  }
}
