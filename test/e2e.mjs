import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startServer } from '../scripts/serve.mjs';

// This is an integration check against the current official ANAC repository.
// A fresh browser context deliberately has no cached data or network mocks.
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'test-results');
const browserErrors = [];
const report = { source: 'live ANAC', startedAt: new Date().toISOString(), checks: [], counts: {} };
const network = { apiResponses: 0, rawResponses: 0 };
let server, browser, context, page, siteUrl;

function isFavicon(url = '') {
  try { return /\/favicon\.(?:ico|png|svg)$/i.test(new URL(url).pathname); }
  catch { return /(?:^|\/)favicon\.(?:ico|png|svg)(?:\?|$)/i.test(url); }
}

async function check(name, run) {
  const started = Date.now();
  await run();
  report.checks.push({ name, durationMs: Date.now() - started });
}

async function route(hash) {
  await page.goto(`${siteUrl}#${hash}`, { waitUntil: 'domcontentloaded' });
}

async function countAtLeast(selector, minimum, timeout = 60_000) {
  await page.waitForFunction(
    ({ selector, minimum }) => document.querySelectorAll(selector).length >= minimum,
    { selector, minimum }, { timeout },
  );
  return page.locator(selector).count();
}

async function settleLayout() {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function noDocumentOverflow(label) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));
  assert.ok(dimensions.content <= dimensions.viewport + 1,
    `${label}: document is ${dimensions.content}px wide in a ${dimensions.viewport}px viewport`);
}

async function noVisibleError() {
  const messages = await page.locator('.error-state:visible, .schema-notice .empty-state:visible').allTextContents();
  assert.deepEqual(messages, [], `The application displayed an error: ${messages.join('\n')}`);
}

async function openFields() {
  await page.getByRole('tab', { name: 'Elenco campi', exact: true }).click();
  await page.locator('.schema-flat[data-loaded="true"]').waitFor({ state: 'visible', timeout: 90_000 });
  return countAtLeast('.schema-flat tbody tr', 81, 90_000);
}

try {
  await mkdir(output, { recursive: true });
  server = await startServer({ port: 0, root });
  siteUrl = server.url.endsWith('/') ? server.url : `${server.url}/`;
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    viewport: { width: 1100, height: 950 },
    locale: 'it-IT', timezoneId: 'Europe/Rome', acceptDownloads: true,
  });
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(60_000);

  page.on('pageerror', error => browserErrors.push({ type: 'pageerror', message: error.stack || error.message }));
  page.on('crash', () => browserErrors.push({ type: 'crash', message: 'Chromium page crashed' }));
  page.on('console', message => {
    if (message.type() !== 'error' || isFavicon(message.location().url || message.text())) return;
    browserErrors.push({ type: 'console', message: message.text(), location: message.location() });
  });
  page.on('requestfailed', request => {
    if (!isFavicon(request.url())) browserErrors.push({
      type: 'requestfailed', url: request.url(), message: request.failure()?.errorText || 'Request failed',
    });
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (response.ok() && url.hostname === 'api.github.com') network.apiResponses++;
    if (response.ok() && url.hostname === 'raw.githubusercontent.com') network.rawResponses++;
    if (response.status() >= 400 && !isFavicon(response.url())) {
      browserErrors.push({ type: 'http', url: response.url(), status: response.status() });
    }
  });

  await check('Load the catalog from the live ANAC repository', async () => {
    await route('/');
    await page.waitForFunction(() => document.body.dataset.ready === 'true'
      || Boolean(document.querySelector('.error-state')), undefined, { timeout: 180_000 });
    await noVisibleError();
    assert.equal(await page.locator('body').getAttribute('data-ready'), 'true');
    report.counts.sheets = await countAtLeast('.sheet-card', 101);
    await page.getByRole('heading', { name: 'Esploratore modello dati PCP', exact: true }).waitFor();
    const guide = page.locator('details.quick-guide');
    assert.equal(await guide.getAttribute('open'), '', 'Original quick guide should initially be expanded');
    await guide.locator('summary').click();
    assert.equal(await guide.evaluate(node => node.open), false, 'Quick guide failed to collapse');
    await guide.locator('summary').click();
    assert.equal(await guide.evaluate(node => node.open), true, 'Quick guide failed to expand');
    assert.ok(network.apiResponses > 0, 'No successful live GitHub API response was observed');
    assert.ok(network.rawResponses > 0, 'No successful live ANAC file response was observed');
    await settleLayout();
    await noDocumentOverflow('Desktop catalog');
    await page.screenshot({ path: path.join(output, 'home.png'), fullPage: false, animations: 'disabled' });
  });

  await check('Search AD3, resolve its fields and download CSV', async () => {
    const search = page.locator('.home-search input');
    await search.fill('AD3');
    await page.waitForFunction(() => document.querySelectorAll('.sheet-card').length === 1);
    assert.equal(await search.evaluate(input => input === document.activeElement), true, 'Filtering lost input focus');
    assert.equal((await page.locator('.sheet-card .code-badge').textContent()).trim(), 'AD3');
    await page.locator('.sheet-card').first().click();
    await page.getByRole('heading', { name: 'AD3', exact: true }).waitFor();
    assert.equal(await page.locator('.detail-header .oas-badge').textContent(), 'OAS 3.0');
    await page.getByRole('tab', { name: 'Schemi', exact: true }).waitFor();
    assert.match(await page.locator('.detail-header .source-link, .detail-header .toolbar a').first().textContent(), /\.ya?ml/i);
    report.counts.ad3Schemas = await countAtLeast('.schema-block', 1);
    report.counts.ad3Fields = await openFields();

    const fields = await page.locator('.schema-flat tbody tr').evaluateAll(rows => rows.map(row => ({
      path: row.cells[0]?.textContent.trim(),
      required: row.cells[3]?.querySelector('.badge')?.textContent.trim(),
      requiredMarker: Boolean(row.cells[3]?.querySelector('.badge.required')),
    })));
    const anacForm = fields.find(field => field.path === '$.anacForm');
    const espd = fields.find(field => field.path === '$.espd');
    assert.ok(anacForm, 'The AD3 root anacForm field is missing');
    assert.equal(anacForm.required, 'Sì');
    assert.equal(anacForm.requiredMarker, true);
    assert.ok(espd, 'The AD3 root espd field is missing');
    assert.equal(espd.required, 'No');
    assert.equal(espd.requiredMarker, false);

    report.counts.ad3Rules = await countAtLeast('.semantic-rules .rule-detail', 1);
    assert.match(await page.locator('.semantic-rules').textContent(), /\bREG7\b/);
    const pendingDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Esporta CSV', exact: true }).click();
    const download = await pendingDownload;
    assert.equal(await download.failure(), null);
    assert.match(download.suggestedFilename(), /\.csv$/i);
    const csvPath = path.join(output, 'ad3-campi.csv');
    await download.saveAs(csvPath);
    const csv = await readFile(csvPath, 'utf8');
    assert.ok(csv.length > 1000, 'The exported CSV is empty or incomplete');
    assert.match(csv, /Campo \(JSONPath\)/);
    assert.ok(csv.includes('"$.anacForm"') && csv.includes('"$.espd"'));
    report.counts.csvBytes = Buffer.byteLength(csv);
    await noVisibleError();
  });

  await check('Open shared schemas and live typological values', async () => {
    await route('/scheda/comuni');
    await page.getByRole('heading', { name: 'Dati comuni', exact: true }).waitFor();
    report.counts.commonSchemas = await countAtLeast('.schema-block', 101);
    await route('/scheda/tipologiche');
    await page.getByRole('heading', { name: 'Modello Dati Tipologiche - OpenAPI 3.0', exact: true }).waitFor();
    report.counts.typologySchemas = await countAtLeast('.schema-block', 11);
    await page.locator('.typology-lists > summary').click();
    await page.locator('.typology-links').getByRole('link', { name: 'codiceScheda', exact: true }).click();
    await page.getByRole('heading', { name: 'codiceScheda', exact: true }).waitFor();
    report.counts.sheetCodes = await countAtLeast('.route-content .data-table tbody tr', 101);
    const typologyDownloadReady = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Esporta CSV', exact: true }).click();
    const typologyDownload = await typologyDownloadReady;
    assert.equal(await typologyDownload.failure(), null);
    assert.match(typologyDownload.suggestedFilename(), /codiceScheda\.csv$/i);
    await page.getByRole('searchbox', { name: 'Cerca valori tipologici', exact: true }).fill('AD3');
    await page.getByRole('cell', { name: 'AD3', exact: true }).waitFor();
    await noVisibleError();
  });

  await check('Find REG7, its DMN expression and linked AD3 sheet', async () => {
    await route('/messaggi-errore');
    const search = page.getByRole('searchbox', { name: 'Cerca messaggi di errore', exact: true });
    await search.waitFor({ state: 'visible', timeout: 180_000 });
    report.counts.errors = await page.locator('.error-table tbody tr').count();
    assert.ok(report.counts.errors > 0, 'The live error catalog is empty');
    await search.fill('REG7');
    const row = page.locator('.error-table tbody tr').filter({ has: page.getByRole('cell', { name: 'REG7', exact: true }) });
    await row.waitFor();
    assert.ok((await row.locator('td').nth(1).textContent()).trim().length > 0, 'REG7 has no Italian description');
    await row.locator('details > summary').click();
    assert.ok((await row.locator('pre').first().textContent()).trim().length > 20, 'REG7 has no DMN expression');
    const sheetLink = row.getByRole('link', { name: 'AD3', exact: true });
    assert.equal(await sheetLink.count(), 1, 'REG7 is not linked to AD3');
    assert.equal(await sheetLink.getAttribute('href'), '#/scheda/AD3');
    const sheetFilter = page.getByRole('combobox', { name: 'Filtra per scheda', exact: true });
    await sheetFilter.selectOption('AD3');
    await row.waitFor();
    assert.ok(await page.locator('.error-table tbody tr').count() >= 1, 'Filtering by AD3 removed REG7');
    const errorCsvReady = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Esporta CSV', exact: true }).click();
    const errorCsv = await errorCsvReady;
    assert.equal(await errorCsv.failure(), null);
    assert.match(errorCsv.suggestedFilename(), /messaggi-errore\.csv$/i);
    await sheetFilter.selectOption('');
    await sheetLink.click();
    await page.getByRole('heading', { name: 'AD3', exact: true }).waitFor();
    await noVisibleError();
  });

  await check('Open the focused orchestrator dialog', async () => {
    await page.getByRole('button', { name: 'Apri nell’orchestratore', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Flusso - dettaglio · AD3', exact: true });
    await dialog.locator('svg.graph-canvas').waitFor({ timeout: 90_000 });
    await dialog.locator('.graph-node[data-node="AD3"]').waitFor();
    report.counts.ad3NeighborNodes = await dialog.locator('.graph-node').count();
    assert.ok(report.counts.ad3NeighborNodes > 0);
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await noVisibleError();
  });

  await check('Select sheets and navigate the orchestrator detail shown in the reference', async () => {
    await page.setViewportSize({ width: 1615, height: 898 });
    await route('/orchestratore');
    await page.getByRole('heading', { name: 'Flusso orchestratore', exact: true }).waitFor();
    await page.locator('.orchestrator-browser svg.graph-canvas').waitFor({ timeout: 90_000 });
    report.counts.orchestratorSheets = await countAtLeast('.orchestrator-sheet', 101);
    const firstCodes = await page.locator('.orchestrator-sheet').evaluateAll(nodes => nodes.slice(0, 3).map(node => node.dataset.code));
    assert.deepEqual(firstCodes, ['PL1_1', 'PL1_2', 'PL1_3']);
    await page.locator('.orchestrator-summary').getByRole('heading', { name: 'PL1_1', exact: true }).waitFor();
    assert.equal(await page.locator('.orchestrator-sheet[data-code="PL1_1"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.graph-node').count(), 2);
    await page.locator('.graph-node[data-node="STATO FINALE"]').waitFor();
    assert.match(await page.locator('.orchestrator-summary').textContent(), /Flussi di appartenenza:\s*—/);
    await settleLayout();
    await noDocumentOverflow('Desktop orchestrator');
    await page.screenshot({ path: path.join(output, 'orchestrator-default.png'), fullPage: false, animations: 'disabled' });

    const search = page.getByRole('searchbox', { name: 'Cerca una scheda nel grafo', exact: true });
    await search.fill('AD3');
    assert.equal(await page.locator('.orchestrator-sheet').count(), 1);
    assert.equal(await search.evaluate(input => input === document.activeElement), true, 'Orchestrator search lost focus');
    await page.locator('.orchestrator-sheet[data-code="AD3"]').click();
    await page.locator('.orchestrator-summary').getByRole('heading', { name: 'AD3', exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#/orchestratore');
    report.counts.graphNodes = await countAtLeast('.graph-node', 2);
    await page.locator('.graph-node[data-node="SC1"]').waitFor();
    await settleLayout();
    await page.screenshot({ path: path.join(output, 'orchestrator-ad3.png'), fullPage: false, animations: 'disabled' });
    const previousZoom = await page.locator('.graph-zoom-value').textContent();
    await page.getByRole('button', { name: 'Aumenta ingrandimento', exact: true }).click();
    await page.waitForFunction(previous => document.querySelector('.graph-zoom-value')?.textContent !== previous, previousZoom);
    await page.getByRole('button', { name: 'Adatta', exact: true }).click();

    // Node activation must move within the orchestrator, not open a model page.
    await page.locator('.graph-node[data-node="SC1"]').press('Enter');
    await page.locator('.orchestrator-summary').getByRole('heading', { name: 'SC1', exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#/orchestratore');
    await page.locator('.orchestrator-sheet[data-code="AD3"]').click();
    await page.locator('.orchestrator-flow-chip[data-flow="115_2"]').waitFor();
    report.counts.flowFilters = await page.locator('.orchestrator-flow-chip[data-flow]:not([data-flow=""])').count();
    await search.fill('');
    assert.equal(await page.evaluate(() => globalThis.dagre?.version), '0.8.5', 'The graph layout engine did not load');
    await page.locator('.orchestrator-flow-chip[data-flow="30"]').click();
    const flowPanel = page.locator('.orchestrator-full-flow');
    await flowPanel.waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('dialog').count(), 0, 'The full flow must remain an inline panel');
    await flowPanel.locator('.graph-node[data-node="AD3"]').waitFor();
    assert.equal(await page.locator('.orchestrator-flow-chip[data-flow="30"]').getAttribute('aria-pressed'), 'true');
    const filteredCount = await page.locator('.orchestrator-sheet').count();
    assert.ok(filteredCount > 1 && filteredCount < report.counts.orchestratorSheets, 'The flow did not filter the sheet list');
    assert.equal(await page.locator('.orchestrator-sheet[data-code="PL1_1"]').count(), 1, 'Blank memberships must match the original view behavior');
    assert.equal(await page.locator('.orchestrator-sheet[data-code="AD3"]').getAttribute('aria-pressed'), 'true');
    report.counts.flow30Sheets = filteredCount;
    await settleLayout();
    await flowPanel.screenshot({ path: path.join(output, 'orchestrator-flow-30.png'), animations: 'disabled' });
    await flowPanel.locator('.graph-node[data-node="SC1"]').press('Enter');
    await page.locator('.orchestrator-summary').getByRole('heading', { name: 'SC1', exact: true }).waitFor();
    assert.equal(await page.locator('.orchestrator-flow-chip[data-flow="30"]').getAttribute('aria-pressed'), 'true', 'Node navigation must preserve the chosen flow');
    await page.locator('.orchestrator-sheet[data-code="AD3"]').click();
    await page.locator('.orchestrator-full-flow .orchestrator-close-flow').click();
    await flowPanel.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.orchestrator-flow-chip[data-flow=""]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.orchestrator-sheet').count(), report.counts.orchestratorSheets);

    // Excluding the selected sheet picks a compatible one; a second click clears the filter.
    await page.locator('.orchestrator-flow-chip[data-flow="5"]').click();
    await flowPanel.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.orchestrator-sheet[data-code="AD3"]').count(), 0);
    assert.notEqual((await page.locator('.orchestrator-summary h2').textContent()).trim(), 'AD3');
    assert.equal(await page.locator('.orchestrator-sheet[aria-pressed="true"]').count(), 1);
    await page.locator('.orchestrator-flow-chip[data-flow="5"]').click();
    await flowPanel.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.orchestrator-flow-chip[data-flow=""]').getAttribute('aria-pressed'), 'true');
    await page.locator('.orchestrator-sheet[data-code="AD3"]').click();

    await page.locator('.orchestrator-open-model').click();
    await page.getByRole('heading', { name: 'AD3', exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#/scheda/AD3');
    await noVisibleError();
  });

  await check('Render the mobile catalog and keep wide tables inside their container', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await route('/');
    await countAtLeast('.sheet-card', 101);
    await settleLayout();
    await noDocumentOverflow('Mobile catalog');
    await page.screenshot({ path: path.join(output, 'mobile.png'), fullPage: false, animations: 'disabled' });
    await page.locator('.home-search input').fill('AD3');
    await page.locator('.sheet-card').first().click();
    await page.getByRole('heading', { name: 'AD3', exact: true }).waitFor();
    await openFields();
    await settleLayout();
    await noDocumentOverflow('Mobile AD3 field table');
    await noVisibleError();
    await route('/orchestratore');
    await page.locator('.orchestrator-sheet[data-code="PL1_1"]').waitFor();
    await page.locator('.graph-node[data-node="PL1_1"]').waitFor();
    await settleLayout();
    await noDocumentOverflow('Mobile orchestrator');
    await page.screenshot({ path: path.join(output, 'orchestrator-mobile.png'), fullPage: false, animations: 'disabled' });
  });

  assert.deepEqual(browserErrors, [], `Browser/network errors:\n${JSON.stringify(browserErrors, null, 2)}`);
  report.ok = true;
  report.network = network;
  console.log([
    `PASS 1/5 · ANAC: ${report.counts.sheets} schede, ${report.counts.commonSchemas} schemi comuni, ${report.counts.typologySchemas} tipologiche.`,
    `PASS 2/5 · AD3: ${report.counts.ad3Fields} campi, ${report.counts.ad3Rules} regole, CSV; ${report.counts.errors} errori consultabili.`,
    `PASS 3/5 · Orchestratore: ${report.counts.orchestratorSheets} schede, PL1_1 iniziale e navigazione dei nodi verificate.`,
    `PASS 4/5 · ${report.counts.flowFilters} filtri: pannello inline, selezione compatibile, ripristino e zoom verificati.`,
    'PASS 5/5 · Desktop e mobile verificati; nessun errore JavaScript o di rete.'
  ].join('\n'));
} catch (error) {
  report.ok = false;
  report.error = error.stack || String(error);
  report.url = page?.url();
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: false, animations: 'disabled' }).catch(() => {});
    report.visibleText = await page.locator('body').innerText({ timeout: 5000 }).catch(() => 'Page unavailable');
  }
  console.error([
    'FAIL 1/5 · Test operativo browser non completato.',
    `FAIL 2/5 · Ultimo controllo completato: ${report.checks.at(-1)?.name || 'nessuno'}.`,
    `FAIL 3/5 · Errore: ${String(error.message || error).replace(/\s+/g, ' ').slice(0, 500)}`,
    `FAIL 4/5 · Errori browser o rete rilevati: ${browserErrors.length}.`,
    'FAIL 5/5 · Dettagli e schermata salvati negli artefatti del test.'
  ].join('\n'));
  process.exitCode = 1;
} finally {
  report.browserErrors = browserErrors;
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'browser-report.json'), `${JSON.stringify(report, null, 2)}\n`).catch(error => {
    console.error(`Cannot save browser diagnostics: ${error.message}`);
    process.exitCode = 1;
  });
  await context?.close();
  await browser?.close();
  await server?.close();
}
