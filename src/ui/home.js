/** Home catalog, reconstructed from the supplied original homepage and PDF. */
const SVG_NS = 'http://www.w3.org/2000/svg';
const collator = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });

function el(tag, className = '', value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = String(value);
  return node;
}

function icon(name) {
  const paths = {
    refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M6.1 8a6 6 0 0 1 9.9-3L20 9', 'M4 15l4 4a6 6 0 0 0 9.9-3'],
    database: ['M20 6c0 2.2-16 2.2-16 0s16-2.2 16 0Z', 'M4 6v12c0 2.2 16 2.2 16 0V6', 'M4 12c0 2.2 16 2.2 16 0'],
    workflow: ['M3 3h7v7H3z', 'M14 14h7v7h-7z', 'M6.5 10v5a2.5 2.5 0 0 0 2.5 2.5h5'],
    search: ['M21 21l-4.3-4.3', 'M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
    book: ['M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1', 'M12 5c3-2 6-2 9-1v15c-3-1-6-1-9 1V5'],
  };
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value);
  }
  svg.classList.add('icon', `icon-${name}`);
  for (const d of paths[name] || []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** Preserve ANAC's filename spelling; underscores can be part of a real code. */
export function displaySheetCode(sheet) {
  return String(sheet.fileName || sheet.displayCode || sheet.id || sheet.code || '')
    .replace(/^modello-dati-schede-/, '')
    .replace(/\.ya?ml$/i, '');
}

function sheetDescription(sheet) {
  return String(sheet.infoDescription || sheet['info-description'] || sheet.info?.description || sheet.description || '');
}

function folded(value) {
  return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('it');
}

function makeGuide() {
  const guide = el('details', 'quick-guide');
  guide.open = true;
  guide.setAttribute('aria-labelledby', 'quick-guide-title');
  const title = el('summary', 'quick-guide-title', 'Guida rapida');
  title.id = 'quick-guide-title';
  title.prepend(icon('book'));
  guide.append(title);
  const list = el('ol');
  const items = [
    ['Trova una scheda', 'usa la ricerca per codice (es. A1.29) o descrizione; le schede sono raggruppate per famiglia.'],
    ['Vista Schemi', 'ogni schema è un blocco apribile; espandi i campi per vedere tipo, obbligatorietà, vincoli e descrizione. Clicca sul nome di un tipo per aprire lo schema collegato.'],
    ['Elenco campi', 'tabella di tutti i campi annidati con JSONPath, tipo, struttura (array/object) e obbligatorietà. Puoi filtrare e scaricare in CSV; i campi idTipologica rimandano alla tabella dei valori su GitHub.'],
    ['Regole semantiche', 'nell’elenco campi la colonna «Regole» elenca le regole che controllano ogni campo; cliccando un codice si scorre al dettaglio sotto la tabella, dove trovi il messaggio d’errore, la «Descrizione» in italiano e il testo «DMN» originale.'],
    ['Messaggi di errore', 'apre la pagina con tutte le regole semantiche in una tabella: codice, descrizione in italiano, testo DMN e le schede che le usano; si filtra per codice, testo o scheda e ogni scheda linka alla propria pagina.'],
    ['Dati comuni e Tipologiche', 'aprili dai pulsanti qui sotto per consultare i tipi condivisi tra le schede.'],
    ['Flusso orchestratore', 'apre il grafo dei passaggi tra le schede. Ogni nodo mostra la fase (pianificazione, pubblicazione, affidamento, aggiudicazione, esecuzione) e i flussi di appartenenza; un passaggio esiste solo tra schede che condividono almeno un flusso (* = tutti i flussi, ! = flusso escluso). La finestra «Flusso - dettaglio» mostra la scheda aperta con le precedenti e le successive; clicca i nodi per navigare.'],
    ['Finestra «Flusso xx»', 'scegliendo un flusso si apre una seconda finestra con tutte le schede di quel flusso e i loro passaggi; le schede visibili nel dettaglio sono evidenziate, cliccate aprono quella scheda, e «chiudi» toglie il filtro.'],
    ['Aggiorna da GitHub', 'ricarica tutte le schede, il flusso orchestratore e le regole semantiche dal repository ufficiale; la copia aggiornata resta salvata in questo browser.'],
  ];
  for (const [label, description] of items) {
    const item = el('li');
    item.append(el('strong', '', `${label}: `));
    if (description.includes('idTipologica')) {
      const [before, after] = description.split('idTipologica');
      item.append(document.createTextNode(before), el('code', 'mono', 'idTipologica'), document.createTextNode(after));
    } else item.append(document.createTextNode(description));
    list.append(item);
  }
  guide.append(list);
  return guide;
}

function progressText(progress) {
  if (typeof progress === 'string') return progress;
  if (!progress || typeof progress !== 'object') return '';
  if (progress.message) return String(progress.message);
  if (Number.isFinite(progress.completed) && Number.isFinite(progress.total)) {
    return `${progress.completed} di ${progress.total}`;
  }
  if (Number.isFinite(progress.done) && Number.isFinite(progress.total)) {
    return `${progress.done} di ${progress.total}`;
  }
  return '';
}

/**
 * @param {HTMLElement} container
 * @param {object} options
 * @returns {() => void} Cleanup for event listeners.
 */
export function renderHome(container, {
  sheets = [], commonCount, typologyCount, checkedAt,
  onNavigate, onRefresh, onOrchestrator, onErrors, onCommon, onTypologies,
  loading = false, progress,
} = {}) {
  const abort = new AbortController();
  const oldSearch = container.querySelector('[data-pcp-search]');
  const previousQuery = oldSearch?.value || '';
  const wasFocused = oldSearch && document.activeElement === oldSearch;
  const selection = wasFocused ? [oldSearch.selectionStart, oldSearch.selectionEnd] : null;
  const shell = el('div', 'home-page');
  const header = el('header', 'home-header');
  header.append(el('p', 'eyebrow mono', 'ANTICORRUZIONE / NPA · MODELLO-DATI'));
  header.append(el('h1', 'page-title', 'Esploratore modello dati PCP'));
  const attribution = el('p', 'attribution muted');
  const original = el('a', '', 'Michele Pizziconi con Lovable');
  original.href = 'https://data-nav-explorer.lovable.app/';
  original.target = '_blank';
  original.rel = 'noopener noreferrer';
  attribution.append(document.createTextNode('Versione autonoma · originale di '), original);
  header.append(attribution);
  header.append(el('p', 'home-intro muted', `${sheets.length || 'Le'} schede OpenAPI del modello dati della Piattaforma Contratti Pubblici ANAC. Apri una scheda per esplorarne gli schemi e i riferimenti, come in Swagger.`));
  shell.append(header, makeGuide());

  const toolbar = el('nav', 'toolbar home-toolbar');
  toolbar.setAttribute('aria-label', 'Strumenti del modello dati');
  function button(label, callback, { symbol, count, primary = false, accent = false, disabled = false } = {}) {
    const node = el('button', `button${primary ? ' primary' : ''}${accent ? ' accent' : ''}`);
    node.type = 'button';
    if (symbol) node.append(icon(symbol));
    node.append(el('span', '', label));
    if (Number.isFinite(count)) node.append(el('span', 'mono muted button-count', `${count} schemi`));
    node.disabled = disabled;
    if (callback) node.addEventListener('click', () => callback(), { signal: abort.signal });
    return node;
  }
  const refresh = button(loading ? 'Aggiornamento in corso…' : 'Aggiorna da GitHub', onRefresh, { symbol: 'refresh', primary: true, disabled: loading });
  if (loading) refresh.setAttribute('aria-busy', 'true');
  toolbar.append(
    refresh,
    button('Visualizza flusso orchestratore', onOrchestrator, { symbol: 'workflow', accent: true }),
    button('Messaggi di errore', onErrors, { accent: true }),
    button('Dati comuni', onCommon, { symbol: 'database', count: commonCount }),
    button('Modello Dati Tipologiche - OpenAPI 3.0', onTypologies, { symbol: 'database', count: typologyCount }),
  );
  shell.append(toolbar);
  const status = el('p', 'muted data-status');
  status.setAttribute('role', 'status');
  const checkedDate = checkedAt ? new Date(checkedAt) : null;
  if (loading) status.textContent = progressText(progress) || 'Caricamento dei dati dal repository ANAC…';
  else if (checkedDate && !Number.isNaN(checkedDate.valueOf())) status.textContent = `Dati aggiornati da GitHub il ${checkedDate.toLocaleString('it-IT')}.`;
  else status.textContent = sheets.length ? 'Dati acquisiti dal repository ufficiale ANAC.' : 'Nessun dato ancora caricato.';
  shell.append(status);

  const searchWrap = el('div', 'search-wrap home-search');
  const search = el('input', 'search-input');
  search.type = 'search';
  search.dataset.pcpSearch = '';
  search.value = previousQuery;
  search.placeholder = 'Cerca per codice o descrizione…';
  search.setAttribute('aria-label', 'Cerca una scheda per codice o descrizione');
  search.autocomplete = 'off';
  searchWrap.append(icon('search'), search);
  shell.append(searchWrap);
  const catalog = el('div', 'catalog');
  catalog.setAttribute('aria-label', 'Catalogo delle schede');
  const announcement = el('p', 'sr-only');
  announcement.setAttribute('aria-live', 'polite');
  shell.append(announcement, catalog);

  const sorted = [...sheets].sort((a, b) => collator.compare(displaySheetCode(a), displaySheetCode(b)));
  function drawCards() {
    const query = folded(search.value).trim();
    const matching = sorted.filter(sheet => folded(`${displaySheetCode(sheet)} ${sheet.id || ''} ${sheet.code || ''} ${sheetDescription(sheet)}`).includes(query));
    const groups = new Map();
    for (const sheet of matching) {
      const family = sheet.family || displaySheetCode(sheet).match(/^[A-Z]+/i)?.[0] || 'Altre';
      if (!groups.has(family)) groups.set(family, []);
      groups.get(family).push(sheet);
    }
    const fragment = document.createDocumentFragment();
    for (const [family, familySheets] of [...groups].sort(([a], [b]) => collator.compare(a, b))) {
      const section = el('section', 'catalog-group');
      section.append(el('h2', 'family-heading mono muted', `${family} · ${familySheets.length}`));
      const grid = el('div', 'card-grid');
      for (const sheet of familySheets) {
        const code = displaySheetCode(sheet);
        const description = sheetDescription(sheet);
        const card = el('a', 'sheet-card');
        card.href = `#/scheda/${encodeURIComponent(code)}`;
        card.dataset.sheetId = sheet.id || code;
        const row = el('div', 'sheet-card-heading');
        row.append(el('span', 'code-badge mono', code));
        if (Number.isFinite(sheet.schemaCount)) row.append(el('span', 'schema-count mono muted', `${sheet.schemaCount} schemi`));
        card.append(row);
        const summary = el('p', 'sheet-description muted', description);
        summary.title = description;
        card.append(summary);
        grid.append(card);
      }
      section.append(grid);
      fragment.append(section);
    }
    if (!matching.length) {
      const empty = el('div', 'empty-state');
      empty.append(el('p', '', loading && !query ? 'Caricamento delle schede…' : 'Nessuna scheda trovata.'));
      if (query) {
        const clear = button('Cancella la ricerca', () => {
          search.value = '';
          drawCards();
          search.focus();
        });
        empty.append(clear);
      }
      fragment.append(empty);
    }
    catalog.replaceChildren(fragment);
    announcement.textContent = `${matching.length} schede visualizzate.`;
  }
  if (onNavigate) catalog.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const card = event.target.closest('a[data-sheet-id]');
    if (!card || !catalog.contains(card)) return;
    event.preventDefault();
    onNavigate(card.dataset.sheetId);
  }, { signal: abort.signal });
  search.addEventListener('input', drawCards, { signal: abort.signal });
  container.replaceChildren(shell);
  drawCards();
  if (wasFocused) {
    search.focus({ preventScroll: true });
    if (selection?.every(Number.isFinite)) {
      // Some engines do not support selection ranges on input[type=search].
      try { search.setSelectionRange(...selection); } catch { /* Focus is preserved. */ }
    }
  }
  return () => abort.abort();
}
