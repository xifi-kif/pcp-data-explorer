/** Read-only access to the official ANAC repository. No token is stored or required. */
const REPOSITORY = 'anticorruzione/npa';
const API = `https://api.github.com/repos/${REPOSITORY}`;
const RAW = `https://raw.githubusercontent.com/${REPOSITORY}`;
const SNAPSHOT_KEY = 'pcp-explorer:anac-snapshot:v1';
const REVISION = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

export class SourceError extends Error {
  constructor(message, { status = null, resetAt = null, cause } = {}) {
    super(message, { cause });
    this.name = 'SourceError';
    this.status = status;
    this.resetAt = resetAt;
  }
}

/** Resolve a file path without allowing another host, repository or parent escape. */
export function normalizeSourcePath(path, fromPath = '') {
  if (typeof path !== 'string' || !path.trim()) throw new SourceError('Percorso ANAC mancante.');
  let pathname;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
    const url = new URL(path);
    const segments = url.pathname.split('/').filter(Boolean);
    if (url.protocol !== 'https:' || url.hostname !== 'raw.githubusercontent.com' ||
        url.username || url.password || segments[0] !== 'anticorruzione' || segments[1] !== 'npa' ||
        segments.length < 4 || (segments[2] !== 'main' && !REVISION.test(segments[2]))) {
      throw new SourceError('Il riferimento non appartiene alla fonte ufficiale ANAC supportata.');
    }
    pathname = segments.slice(3).join('/');
  } else {
    if (path.startsWith('//') || path.includes('\\')) throw new SourceError('Percorso ANAC non valido.');
    const fragmentFree = path.split('#')[0].split('?')[0];
    const parent = fromPath ? fromPath.split('/').slice(0, -1) : [];
    pathname = (fragmentFree.startsWith('/') ? fragmentFree : [...parent, fragmentFree].join('/')).replace(/^\/+/, '');
  }
  const resolved = [];
  for (const encoded of pathname.split('/')) {
    let segment;
    try { segment = decodeURIComponent(encoded); } catch { throw new SourceError('Codifica del percorso ANAC non valida.'); }
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!resolved.length) throw new SourceError('Il percorso esce dal repository ANAC.');
      resolved.pop();
    } else {
      if (/[\\/\u0000-\u001f]/.test(segment)) throw new SourceError('Percorso ANAC non valido.');
      resolved.push(segment);
    }
  }
  if (!resolved.length) throw new SourceError('Percorso ANAC mancante.');
  return resolved.join('/');
}

export function sourceUrl(path, commit = 'main') {
  if (commit !== 'main' && !REVISION.test(commit)) throw new SourceError('Revisione ANAC non valida.');
  return `${RAW}/${commit}/${normalizeSourcePath(path).split('/').map(encodeURIComponent).join('/')}`;
}

function validSnapshot(snapshot) {
  return snapshot && REVISION.test(snapshot.commit) && Array.isArray(snapshot.tree) &&
    Number.isFinite(snapshot.checkedAt) && snapshot.tree.every(entry => entry && typeof entry.path === 'string');
}

/**
 * One branch lookup and one tree lookup choose a coherent revision. All subsequent
 * downloads use that immutable commit, so one page never mixes model versions.
 * Storage is optional; a stale fallback is returned only when explicitly requested.
 */
export class AnacSource {
  constructor({ fetch: fetchImpl = globalThis.fetch, storage = null, cache = null,
    now = () => Date.now(), checkIntervalMs = 300_000, timeoutMs = 30_000,
    maxFileBytes = 32 * 1024 * 1024 } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch è necessario.');
    // Native browser fetch requires its Window receiver when stored on a class.
    this.fetch = fetchImpl.bind(globalThis);
    this.storage = storage;
    this.cache = cache;
    this.now = now;
    this.checkIntervalMs = checkIntervalMs;
    this.timeoutMs = timeoutMs;
    this.maxFileBytes = maxFileBytes;
    this.snapshot = null;
    this.pendingInitialization = null;
    this.files = new Map();
    try {
      const saved = JSON.parse(storage?.getItem(SNAPSHOT_KEY) ?? 'null');
      if (validSnapshot(saved)) this.snapshot = saved;
    } catch { /* Storage may be disabled or evicted. Network access still works. */ }
  }

  get commit() { return this.snapshot?.commit ?? null; }

  async request(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetch(url, { signal: controller.signal, credentials: 'omit', cache: url.startsWith(API) ? 'no-store' : 'default' });
      if (!response.ok) {
        const remaining = response.headers.get('x-ratelimit-remaining');
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        const limited = response.status === 429 || (response.status === 403 && remaining === '0');
        throw new SourceError(limited
          ? 'Limite temporaneo delle API GitHub raggiunto. Riprova dopo il ripristino del limite.'
          : `Impossibile leggere la fonte ANAC (HTTP ${response.status}).`, {
          status: response.status, resetAt: limited && reset ? new Date(reset * 1000).toISOString() : null
        });
      }
      const length = Number(response.headers.get('content-length'));
      if (length > this.maxFileBytes) throw new SourceError('Il file ANAC supera la dimensione supportata.');
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > this.maxFileBytes) throw new SourceError('Il file ANAC supera la dimensione supportata.');
      return bytes;
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(controller.signal.aborted
        ? 'Tempo di attesa esaurito durante il recupero dei dati ANAC.'
        : 'Connessione alla fonte ANAC non riuscita. Verifica la rete e riprova.', { cause: error });
    } finally { clearTimeout(timer); }
  }

  async requestJSON(url) {
    const text = new TextDecoder().decode(await this.request(url));
    try { return JSON.parse(text); }
    catch (cause) { throw new SourceError('La fonte ANAC ha restituito un documento JSON non valido.', { cause }); }
  }

  async initialize({ refresh = false, allowStale = false } = {}) {
    const age = this.snapshot ? this.now() - this.snapshot.checkedAt : Infinity;
    if (!refresh && this.snapshot && age >= 0 && age < this.checkIntervalMs) {
      return { ...this.snapshot, stale: false, cached: true };
    }
    if (!this.pendingInitialization) this.pendingInitialization = this.updateSnapshot().finally(() => { this.pendingInitialization = null; });
    try { return await this.pendingInitialization; }
    catch (error) {
      if (allowStale && this.snapshot) return { ...this.snapshot, stale: true, warning: error.message };
      throw error;
    }
  }

  async updateSnapshot() {
    const branch = await this.requestJSON(`${API}/branches/main`);
    const commit = branch.commit?.sha;
    if (!REVISION.test(commit ?? '')) throw new SourceError('Revisione ANAC assente nella risposta GitHub.');
    let tree = this.snapshot?.commit === commit ? this.snapshot.tree : null;
    let treeSha = this.snapshot?.commit === commit ? this.snapshot.treeSha : null;
    if (!tree) {
      const listing = await this.requestJSON(`${API}/git/trees/${commit}?recursive=1`);
      if (listing.truncated) throw new SourceError('L’elenco dei file ANAC è incompleto: caricamento interrotto per evitare risultati parziali.');
      if (!Array.isArray(listing.tree) || !listing.tree.every(entry => entry && typeof entry.path === 'string')) {
        throw new SourceError('Elenco dei file ANAC non valido.');
      }
      tree = listing.tree.filter(entry => entry.type === 'blob').map(({ path, sha, size, type }) => ({ path, sha, size, type }));
      treeSha = listing.sha;
    }
    const changed = Boolean(this.snapshot && this.snapshot.commit !== commit);
    const next = { commit, treeSha, tree, checkedAt: this.now() };
    this.snapshot = next;
    if (changed) this.files.clear();
    try { this.storage?.setItem(SNAPSHOT_KEY, JSON.stringify(next)); } catch { /* Optional cache. */ }
    return { ...next, stale: false, cached: false, changed };
  }

  async readBytes(path) {
    if (!this.snapshot) await this.initialize();
    const normalized = normalizeSourcePath(path);
    const commit = this.snapshot.commit;
    const key = `${commit}/${normalized}`;
    if (!this.files.has(key)) {
      const pending = (async () => {
        try { const cached = await this.cache?.get(key); if (cached instanceof ArrayBuffer) return cached; } catch { /* Optional cache. */ }
        const bytes = await this.request(sourceUrl(normalized, commit));
        try { await this.cache?.set(key, bytes); } catch { /* Quota errors must not block reading. */ }
        return bytes;
      })().catch(error => { this.files.delete(key); throw error; });
      this.files.set(key, pending);
    }
    return (await this.files.get(key)).slice(0);
  }

  async readText(path) { return new TextDecoder().decode(await this.readBytes(path)); }

  async readJSON(path) {
    try { return JSON.parse(await this.readText(path)); }
    catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(`JSON ANAC non valido: ${normalizeSourcePath(path)}.`, { cause: error });
    }
  }
}

export const ANAC_PATHS = Object.freeze({
  catalog: 'docs/modello-dati/tipologiche/codiceScheda.json',
  common: 'docs/modello-dati/schede/modello-dati-schede-dati-comuni.yaml',
  typologySchema: 'docs/modello-dati/modello-dati-tipologiche.yaml',
  errors: 'docs/modello-dati/tipologiche/errori.json',
  orchestrator: 'docs/orchestratore/schema-cronologia-schede.xlsx'
});
