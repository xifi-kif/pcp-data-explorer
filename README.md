# Esploratore modello dati PCP

Applicazione web indipendente per consultare i dati pubblici della Piattaforma Contratti Pubblici di ANAC.

**Sito:** https://xifi-kif.github.io/pcp-data-explorer/

La pagina iniziale e l’orchestratore riproducono i riferimenti forniti dell'app https://data-nav-explorer.lovable.app/, sviluppata da Michele Pizziconi con Lovable. Questa implementazione è scritta autonomamente: non contiene il codice proprietario del progetto Lovable e non è un prodotto ufficiale ANAC. Il comportamento dell’orchestratore, la sua disposizione e i colori sono stati confrontati anche con i file pubblici contenuti in un HAR fornito dall’utente. Il HAR e i bundle originali sono soltanto materiale di analisi e non sono distribuiti con il sito. Le altre viste interne possono essere ulteriormente allineate ai riferimenti disponibili.

## Funzioni

- Catalogo delle schede, ricerca per codice e descrizione e raggruppamento per famiglia.
- Esplorazione OpenAPI: campi annidati, riferimenti locali e comuni, tipi, vincoli e obbligatorietà.
- Elenco dei campi con JSONPath, filtri ed esportazione CSV.
- Dati comuni, modello delle tipologiche e tabelle dei valori.
- Regole semantiche DMN, messaggi di errore in italiano e schede correlate.
- Orchestratore con ricerca, elenco filtrato per flusso, grafo di dettaglio e secondo pannello del flusso completo; zoom e trascinamento.
- Recupero dei dati da GitHub e cache facoltativa nel browser.

## Aggiornamento dei dati

La fonte è esclusivamente il repository pubblico [anticorruzione/npa](https://github.com/anticorruzione/npa).

All'apertura viene verificata la revisione del branch `main`, con una cache dei metadati di cinque minuti. L'app legge tutti i file di una sessione dalla stessa revisione immutabile, evitando di mescolare versioni. Il pulsante **Aggiorna da GitHub** forza una nuova verifica. Un aggiornamento ANAC non richiede una nuova compilazione o pubblicazione dell'app.

Le descrizioni e i conteggi sono derivati dai dati caricati. Le versioni storiche delle schede restano distinguibili. I file vengono scaricati direttamente da `raw.githubusercontent.com`; le API GitHub servono solo per individuare la revisione e l'elenco dei file. Non sono richiesti token GitHub né credenziali istituzionali. Un limite API o un errore di rete viene mostrato esplicitamente; l'eventuale ripiego su una revisione in cache è segnalato.

### Fonti

| Area | Percorso nel repository ANAC |
| --- | --- |
| Schede | `docs/modello-dati/schede/` |
| Dati comuni | `docs/modello-dati/schede/modello-dati-schede-dati-comuni.yaml` |
| Descrizioni delle schede | `docs/modello-dati/tipologiche/codiceScheda.json` |
| Modello tipologiche | `docs/modello-dati/modello-dati-tipologiche.yaml` |
| Valori tipologici ed errori | `docs/modello-dati/tipologiche/` |
| Regole semantiche | `docs/modello-dati/regole/` |
| Orchestratore | `docs/orchestratore/schema-cronologia-schede.xlsx` |

## Esecuzione locale

Per visualizzare l'app non occorre compilare: è un sito statico con moduli JavaScript, CSS, font e librerie distribuiti insieme al codice. Il nucleo dati è indipendente dall'interfaccia.

```bash
node scripts/serve.mjs
```

Aprire l'indirizzo stampato nel terminale. Sono necessari un browser moderno e una connessione a GitHub per il primo caricamento. L'uso di un server HTTP locale è necessario perché i browser limitano i moduli aperti direttamente tramite `file://`.

## Verifiche

```bash
npm install --ignore-scripts
npm test
npm run verify:live
npx playwright install chromium
npm run test:browser
```

Le dipendenze npm sono impiegate solo per le verifiche di sviluppo. Le librerie necessarie nel browser sono comprese in `src/vendor/` e i font in `assets/`.

I test verificano risoluzione dei riferimenti, ereditarietà `allOf`, alternative, cicli, obbligatorietà condizionale, output DMN, versioni e flussi, cache, errori di rete e CSV. La verifica di integrazione legge un campione reale ANAC. I test browser consultano dati reali, esplorano AD3, esportano un CSV, verificano errori e tipologiche. Per l’orchestratore verificano selezione iniziale, ordine delle schede, ricerca, navigazione dei nodi, pannello inline del flusso 30, filtro dell’elenco, selezione automatica di una scheda compatibile e ripristino del filtro, apertura del modello e zoom. Controllano il layout su desktop e mobile e producono un riepilogo operativo di cinque righe; il dettaglio resta nel report JSON e nelle schermate del test.

## Pubblicazione

Il workflow `.github/workflows/pages.yml` esegue le verifiche e distribuisce solo i file del sito su GitHub Pages. Il checkout imposta `GIT_DEFAULT_HASH=sha256` perché questo repository utilizza SHA-256. Gli URL interni usano frammenti (`#/scheda/AD3`), così funzionano sotto `/pcp-data-explorer/` senza riscritture del server.

## Interpretazione del modello

- L'obbligatorietà è relativa all'oggetto contenitore. Il figlio obbligatorio di un contenitore facoltativo viene indicato come condizionale.
- Le regole FEEL sono consultabili come testo; l'app non le esegue. I collegamenti campo-regola derivano dai riferimenti espliciti nel testo DMN e non costituiscono un validatore degli appalti.
- L'orchestratore conserva le versioni e le date di validità; la vista del grafo considera quelle valide alla data corrente e i flussi condivisi.
- Per riprodurre l’interfaccia originale, la vista include nei filtri anche le schede con appartenenza al flusso vuota, lasciando il valore grezzo intatto e mostrando «—». È una convenzione di presentazione dell’originale: la nota ANAC definisce `*` e `!`, ma non il significato della cella vuota.
- Eventuali codici di flusso ambigui presenti nel file Excel vengono conservati e segnalati, senza convertirli arbitrariamente in altri codici.

## Attribuzioni

L'app originale è di Michele Pizziconi, realizzata con Lovable. I dati sono del repository ANAC, il cui README indica [EUPL 1.2](https://github.com/anticorruzione/npa#licenza). Le licenze delle librerie e dei font distribuiti sono riportate in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
