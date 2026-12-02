import yaml from './vendor/js-yaml.mjs';
import { AnacSource, ANAC_PATHS, sourceUrl } from './data/source.js';
import { createFileCache } from './data/cache.js';
import { buildCatalog, findSheet, italianDescription } from './data/catalog.js';
import { SchemaRegistry } from './data/schemas.js';
import { parseDmn } from './data/dmn.js';
import { parseOrchestratorXlsx } from './data/orchestrator.js';
import { renderHome, displaySheetCode } from './ui/home.js';
import { renderSchemaView } from './ui/schema-view.js';
import { renderOrchestratorView } from './ui/orchestrator-view.js';
import { element as el, button, externalLink, downloadCsv, mapPool } from './ui/dom.js';

const root=document.getElementById('content');
document.querySelector('.skip-link')?.addEventListener('click',event=>{
  event.preventDefault();root.focus();root.scrollIntoView({block:'start'});
});
let model, cleanup=()=>{}, routeSerial=0, busy=false, graphPromise, ruleIndexPromise;
const ruleDocuments=new Map();
let storage=null;
try { storage=window.localStorage; } catch { /* Optional browser cache. */ }
const fileCache=createFileCache();

function navigate(target) {
  if (typeof target==='string') {
    const sheet=findSheet(model.sheets,target) || model.sheets.find(x=>displaySheetCode(x)===target);
    location.hash=`/scheda/${encodeURIComponent(sheet?displaySheetCode(sheet):target)}`;
  } else {
    const query=new URLSearchParams({path:target.path,pointer:target.pointer || '',title:target.title || 'Schema'});
    location.hash=`/schema?${query}`;
  }
}
function navLink(label,hash) { const a=el('a','button',label); a.href=hash; return a; }
function navBar() {
  const nav=el('nav','page-nav'); nav.setAttribute('aria-label','Navigazione');
  nav.append(navLink('← Tutte le schede','#/'),navLink('Dati comuni','#/scheda/comuni'),navLink('Tipologiche','#/scheda/tipologiche'),navLink('Messaggi di errore','#/messaggi-errore'));
  return nav;
}
function footer(container) {
  const foot=el('footer','site-footer');
  foot.append(document.createTextNode('Dati: '),externalLink('ANAC · anticorruzione/npa','https://github.com/anticorruzione/npa'),document.createTextNode(' · Applicazione indipendente, non ufficiale ANAC.'));
  if(model) foot.append(el('span','revision mono',`Revisione dati ${model.manifest.commit.slice(0,10)}`));
  container.append(foot);
}
function showError(container,error,retry) {
  const panel=el('section','panel error-state'); panel.setAttribute('role','alert');
  panel.append(el('h2','', 'Impossibile completare il caricamento'),el('p','',error?.message || String(error)));
  if(error?.resetAt) panel.append(el('p','muted',`Ripristino del limite GitHub: ${new Date(error.resetAt).toLocaleString('it-IT')}.`));
  if(retry)panel.append(button('Riprova',retry,'button primary'));
  container.append(panel);
}
function loading(container,message) {
  const p=el('p','loading-status',message); p.setAttribute('role','status'); container.append(p);return p;
}

async function loadModel(refresh=false) {
  if(busy)return;
  busy=true;
  const old=model;
  let status;
  if(!old) {
    root.replaceChildren(el('p','eyebrow','ANTICORRUZIONE / NPA · MODELLO-DATI'),el('h1','page-title','Esploratore modello dati PCP'));
    status=loading(root,'Connessione al repository ufficiale ANAC…');
  } else {
    status=el('div','refresh-banner','Verifica degli aggiornamenti ANAC…');status.setAttribute('role','status');root.prepend(status);
  }
  try {
    const source=new AnacSource({storage,cache:fileCache});
    const manifest=await source.initialize({refresh,allowStale:true});
    const registry=new SchemaRegistry(source,{parseYaml:text=>yaml.load(text,{schema:yaml.JSON_SCHEMA})});
    const [codes,errors,common,typology]=await Promise.all([
      source.readJSON(ANAC_PATHS.catalog),source.readJSON(ANAC_PATHS.errors),registry.load(ANAC_PATHS.common),registry.load(ANAC_PATHS.typologySchema)
    ]);
    const catalog=buildCatalog(manifest.tree,codes); let loaded=0;
    status.textContent=`Caricamento delle schede ANAC: 0 / ${catalog.sheets.length}…`;
    const sheets=await mapPool(catalog.sheets,6,async sheet=>{
      const doc=await registry.load(sheet.path);
      loaded++;status.textContent=`Caricamento delle schede ANAC: ${loaded} / ${catalog.sheets.length}…`;
      return {...sheet,infoDescription:doc.info?.description || sheet.description,schemaCount:Object.keys(doc.components?.schemas || {}).length};
    });
    model={...catalog,sheets,source,registry,manifest,errors,commonCount:Object.keys(common.components?.schemas || {}).length,typologyCount:Object.keys(typology.components?.schemas || {}).length};
    graphPromise=null;ruleIndexPromise=null;ruleDocuments.clear();
    document.body.dataset.ready='true';
    await renderRoute();
  } catch(error) {
    if(old) { status.remove();showError(root,error,()=>loadModel(true)); }
    else { root.replaceChildren(el('h1','page-title','Esploratore modello dati PCP'));showError(root,error,()=>loadModel(true)); }
  } finally {busy=false;}
}

async function loadRules(id) {
  const sheet=findSheet(model.sheets,id);
  const file=model.rules.find(x=>x.id===id) || (sheet?.rulePath ? {path:sheet.rulePath} : null);
  if(!file)return null;
  return loadRuleDocument(file.path);
}
async function loadRuleDocument(path) {
  const key=`${model.source.commit}/${path}`;
  if(!ruleDocuments.has(key)) {
    const source=model.source;
    ruleDocuments.set(key,source.readText(path).then(xml=>({...parseDmn(xml),sourcePath:path})).catch(error=>{ruleDocuments.delete(key);throw error;}));
  }
  return ruleDocuments.get(key);
}
async function loadRuleIndex(onProgress=()=>{}) {
  if(!ruleIndexPromise) {
    let done=0;
    ruleIndexPromise=mapPool(model.rules,6,async file=>{
      const doc=await loadRuleDocument(file.path);
      onProgress(++done,model.rules.length);
      return doc.rules.map(rule=>({...rule,sheetId:file.id,sheetCode:file.code,sourcePath:file.path}));
    }).then(groups=>{
      const byCode=new Map();
      for(const rule of groups.flat())for(const code of rule.errorCodes){
        if(!byCode.has(code))byCode.set(code,[]);byCode.get(code).push(rule);
      }
      return byCode;
    }).catch(error=>{ruleIndexPromise=null;throw error;});
  }
  return ruleIndexPromise;
}
async function loadGraph() {
  if(!graphPromise)graphPromise=model.source.readBytes(ANAC_PATHS.orchestrator)
    .then(bytes=>parseOrchestratorXlsx(bytes,{unzip:globalThis.JSZip,DOMParser:globalThis.DOMParser}))
    .catch(error=>{graphPromise=null;throw error;});
  return graphPromise;
}
async function openGraph(code) {
  const dialog=el('dialog','app-dialog');const content=el('section','dialog-body');
  const title=el('h2','',`Flusso - dettaglio · ${code}`); title.id='flow-detail-title';dialog.setAttribute('aria-labelledby',title.id);
  const close=button('Chiudi',()=>dialog.close()); const header=el('header','dialog-header');header.append(title,close);dialog.append(header,content);document.body.append(dialog);
  const previous=document.activeElement;let dispose=()=>{};
  dialog.addEventListener('close',()=>{dispose();dialog.remove();previous?.focus?.();},{once:true});dialog.showModal();loading(content,'Caricamento del flusso orchestratore…');
  try {const graph=await loadGraph();if(!dialog.isConnected)return;content.replaceChildren();dispose=renderOrchestratorView(content,{graph,focusCode:code,onSheet:id=>{dialog.close();navigate(id);},onClose:()=>dialog.close()});}
  catch(error){content.replaceChildren();showError(content,error);}
}

async function renderErrors(container,serial) {
  container.append(el('p','eyebrow','MODELLO DATI PCP / REGOLE SEMANTICHE'),el('h1','page-title','Messaggi di errore'));
  container.append(el('p','muted','Codici, descrizioni in italiano, testo DMN e schede che utilizzano ciascuna regola semantica.'));
  const status=loading(container,'Caricamento delle regole semantiche…');
  const index=await loadRuleIndex((done,total)=>{status.textContent=`Caricamento regole semantiche: ${done} / ${total}…`;});
  if(serial!==routeSerial)return;
  status.remove();const toolbar=el('div','toolbar');const input=el('input','search-input');input.type='search';input.placeholder='Cerca per codice, descrizione o testo DMN…';input.setAttribute('aria-label','Cerca messaggi di errore');
  const select=el('select','select-input');select.setAttribute('aria-label','Filtra per scheda');select.append(new Option('Tutte le schede',''));
  for(const entry of model.rules)select.append(new Option(entry.id,entry.id));
  const count=el('p','muted');count.setAttribute('role','status');
  const table=el('table','data-table error-table');const head=el('thead');const tr=el('tr');for(const text of ['Codice','Descrizione','Testo DMN','Schede'])tr.append(el('th','',text));head.append(tr);const body=el('tbody');table.append(head,body);const wrap=el('div','table-wrap');wrap.append(table);
  const sourceRecords=new Map(model.errors.map(row=>[String(row.codice),{...row,rules:index.get(String(row.codice)) || []}]));
  for(const [code,rules]of index)if(!sourceRecords.has(code))sourceRecords.set(code,{codice:code,descrizione:{it:'Codice presente nelle regole DMN; descrizione assente nella tipologica errori.'},rules});
  const records=[...sourceRecords.values()].sort((a,b)=>a.codice.localeCompare(b.codice,'it',{numeric:true}));
  function ruleText(rule){return [rule.description,...rule.inputs.map(input=>`${input.label || input.expression}: ${input.text}`),...rule.outputs.map(output=>output.raw)].filter(Boolean).join('\n');}
  let filtered=records;
  function draw() {
    const query=input.value.toLocaleLowerCase('it').trim();
    filtered=records.filter(row=>(!select.value || row.rules.some(rule=>rule.sheetId===select.value))&&(!query || [row.codice,italianDescription(row),...row.rules.map(ruleText),...row.rules.map(r=>r.sheetId)].join(' ').toLocaleLowerCase('it').includes(query)));
    body.replaceChildren();count.textContent=`${filtered.length} messaggi di errore`;
    for(const row of filtered){
      const tr=el('tr');tr.append(el('td','mono',row.codice),el('td','',italianDescription(row)));const dmn=el('td');
      if(!row.rules.length)dmn.append(el('span','muted','Nessun riferimento nelle regole DMN pubblicate.'));
      else {const unique=new Map(row.rules.map(rule=>[ruleText(rule),rule]));const details=el('details');details.append(el('summary','',`${unique.size} ${unique.size===1?'regola':'regole'} DMN`));for(const [text,rule]of unique){details.append(el('pre','dmn-code',text),externalLink('Apri DMN originale',sourceUrl(rule.sourcePath,model.source.commit)));}dmn.append(details);}
      const cards=el('td','sheet-links');for(const id of [...new Set(row.rules.map(r=>r.sheetId))]){
        const sheet=findSheet(model.sheets,id);if(sheet){const link=el('a','code-badge',displaySheetCode(sheet));link.href=`#/scheda/${encodeURIComponent(displaySheetCode(sheet))}`;cards.append(link);}else{const file=model.rules.find(x=>x.id===id);cards.append(externalLink(id,sourceUrl(file.path,model.source.commit),'code-badge'));}
      }
      tr.append(dmn,cards);body.append(tr);
    }
  }
  input.addEventListener('input',draw);select.addEventListener('change',draw);
  toolbar.append(input,select,button('Esporta CSV',()=>downloadCsv('messaggi-errore.csv',['Codice','Descrizione','Testo DMN','Schede'],filtered.map(row=>[row.codice,italianDescription(row),row.rules.map(ruleText).join('\n\n'),[...new Set(row.rules.map(r=>r.sheetId))].join(', ')]))));
  container.append(toolbar,count,wrap);draw();
}

async function renderTypology(container,name,serial) {
  const file=model.typologies.find(x=>x.id===name);
  if(!file)throw Error('Tabella tipologica non presente nel repository ANAC.');
  const rows=await model.source.readJSON(file.path);if(serial!==routeSerial)return;
  if(!Array.isArray(rows))throw Error('Formato della tabella tipologica non supportato.');
  container.append(el('p','eyebrow','MODELLO DATI PCP / TIPOLOGICHE'),el('h1','page-title',name));
  const toolbar=el('div','toolbar');const input=el('input','search-input');input.type='search';input.placeholder='Cerca un codice o una descrizione…';input.setAttribute('aria-label','Cerca valori tipologici');
  const count=el('p','muted');count.setAttribute('role','status');const table=el('table','data-table');const head=el('thead');const header=el('tr');for(const text of ['Codice','Descrizione italiana','Validità dal','Validità al'])header.append(el('th','',text));head.append(header);const body=el('tbody');table.append(head,body);const wrap=el('div','table-wrap');wrap.append(table);
  let filtered=rows;
  const values=row=>[row.codice,italianDescription(row),row.dataInizio || '—',row.dataFine || '—'];
  function draw(){const query=input.value.toLocaleLowerCase('it').trim();filtered=rows.filter(row=>values(row).join(' ').toLocaleLowerCase('it').includes(query));count.textContent=`${filtered.length} valori`;body.replaceChildren(...filtered.map(row=>{const tr=el('tr');values(row).forEach((value,i)=>tr.append(el('td',i===0?'mono':'',value)));return tr;}));}
  toolbar.append(input,button('Esporta CSV',()=>downloadCsv(`${name}.csv`,['Codice','Descrizione italiana','Validità dal','Validità al'],filtered.map(values))),externalLink('JSON originale',sourceUrl(file.path,model.source.commit),'button'));
  input.addEventListener('input',draw);container.append(toolbar,count,wrap);draw();
}

async function renderRoute() {
  if(!model)return;
  const serial=++routeSerial;cleanup();cleanup=()=>{};root.replaceChildren();
  const route=location.hash.slice(1) || '/';
  const [pathname,query='']=route.split('?');
  const container=el('section','route-content');
  const isOrchestrator=pathname==='/orchestratore';
  document.body.classList.toggle('orchestrator-body',isOrchestrator);
  root.classList.toggle('orchestrator-page-shell',isOrchestrator);
  container.classList.toggle('orchestrator-route',isOrchestrator);
  if(pathname!=='/' && !isOrchestrator)root.append(navBar());root.append(container);
  if(model.manifest.stale)root.prepend(el('p','notice',`Dati dalla cache del ${new Date(model.manifest.checkedAt).toLocaleString('it-IT')}. ${model.manifest.warning}`));
  try {
    if(pathname==='/') {
      cleanup=renderHome(container,{...model,checkedAt:model.manifest.checkedAt,onNavigate:navigate,onRefresh:()=>loadModel(true),onOrchestrator:()=>location.hash='/orchestratore',onErrors:()=>location.hash='/messaggi-errore',onCommon:()=>location.hash='/scheda/comuni',onTypologies:()=>location.hash='/scheda/tipologiche'});
      document.title='Esploratore modello dati PCP';
    } else if(pathname==='/messaggi-errore') {
      await renderErrors(container,serial);if(serial!==routeSerial)return;document.title='Messaggi di errore · PCP';
    } else if(pathname.startsWith('/tipologica/')) {
      const name=decodeURIComponent(pathname.slice('/tipologica/'.length));await renderTypology(container,name,serial);if(serial!==routeSerial)return;document.title=`${name} · Tipologiche PCP`;
    } else if(pathname==='/orchestratore') {
      const home=el('a','orchestrator-home','← Home');home.href='#/';
      container.append(home,el('h1','page-title','Flusso orchestratore'),el('p','orchestrator-intro','Seleziona una scheda: il grafo mostra a sinistra le schede da cui si arriva e a destra quelle raggiungibili. Clicca un nodo per spostarti. Un passaggio è mostrato solo se le due schede appartengono ad almeno un flusso comune (* = tutti i flussi, ! = flusso escluso). Ogni nodo riporta anche la fase della scheda.'));
      const status=loading(container,'Caricamento dell’orchestratore…');const graph=await loadGraph();if(serial!==routeSerial)return;status.remove();
      const host=el('div');container.append(host);cleanup=renderOrchestratorView(host,{graph,onSheet:navigate});
      container.append(externalLink('File originale dell’orchestratore',sourceUrl(ANAC_PATHS.orchestrator,model.source.commit),'source-link'));document.title='Flusso orchestratore · PCP';
    } else if(pathname.startsWith('/scheda/') || pathname==='/schema') {
      let path,title,description,kind='sheet',pointer='',sheetCode;
      if(pathname==='/schema') {const params=new URLSearchParams(query);path=params.get('path');pointer=params.get('pointer') || '';title=params.get('title') || 'Schema';kind='schema';}
      else {const id=decodeURIComponent(pathname.slice('/scheda/'.length));
        if(id==='comuni') {path=ANAC_PATHS.common;title='Dati comuni';kind='common';description='Schemi condivisi tra le schede del modello dati PCP.';}
        else if(id==='tipologiche') {path=ANAC_PATHS.typologySchema;title='Modello Dati Tipologiche - OpenAPI 3.0';kind='common';description='Schemi delle tabelle tipologiche e dei valori di codifica ANAC.';}
        else {const sheet=findSheet(model.sheets,id) || model.sheets.find(x=>displaySheetCode(x)===id);if(!sheet)throw Error('Scheda non presente nel catalogo ANAC.');path=sheet.path;title=displaySheetCode(sheet);description=sheet.infoDescription;sheetCode=sheet.id;}
      }
      const dispose=await renderSchemaView(container,{registry:model.registry,path,title,description,kind,pointer,sheetCode,onNavigate:navigate,onTypology:name=>location.hash=`/tipologica/${encodeURIComponent(name)}`,onOrchestrator:openGraph,loadRules:kind==='sheet'?loadRules:null,errors:model.errors});
      if(serial!==routeSerial){dispose();return;}
      cleanup=dispose;
      document.title=`${title} · PCP`;
      if(path===ANAC_PATHS.typologySchema) {
        const details=el('details','panel typology-lists');details.append(el('summary','',`Tabelle dei valori (${model.typologies.length})`));const links=el('div','typology-links');for(const row of model.typologies){const link=el('a','code-badge',row.id);link.href=`#/tipologica/${encodeURIComponent(row.id)}`;links.append(link);}details.append(links);container.append(details);
      }
    } else throw Error('Pagina non trovata. Torna al catalogo delle schede.');
  } catch(error) {if(serial===routeSerial)showError(container,error,renderRoute);}
  if(serial===routeSerial){footer(root);window.scrollTo({top:0});}
}

window.addEventListener('hashchange',()=>{renderRoute().catch(error=>showError(root,error));});
loadModel();
