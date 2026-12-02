# Confronto tecnico con l'app originale (02/12/2026)

## Materiali analizzati
- Archivio `pcp-data-explorer.zip` scaricato con wget: HTML prerenderizzato, bundle JavaScript, CSS, favicon, robots.txt e script ausiliario (6 file, 3 directory).
- HAR `data-nav-explorer.lovable.app.har`: 35 richieste, con moduli caricati visitando catalogo, scheda e orchestratore.
- Screenshot e PDF del catalogo, screenshot dell'orchestratore.

Il pacchetto contiene codice *compilato*, non i sorgenti completi; nel repository del clone non sono stati copiati il codice compilato, i file HAR né le risorse proprietarie.

## Aree e test

| Sezione | Evidenza originale | Funzionalità clone | Verifica automatizzata |
|---|---|---|---|
| Catalogo | screenshot, HTML, modulo routes | 151 schede, famiglie, ricerca, guida apribile, pulsanti | caricamento live, ricerca AD3, guida, desktop/mobile |
| Scheda | modulo scheda._id | schema, versione, badge OAS, campi JSONPath, riferimenti, CSV, DMN | AD3, vincoli/obbligatorietà, 141 campi, CSV, 25 regole |
| Dati comuni | catalogo, guida | schemi comuni consultabili | caricamento di 252 schemi |
| Tipologiche | catalogo, guida | modelli OpenAPI e valori codificati | 39 schemi, lista codiceScheda, filtro AD3, CSV |
| Messaggi di errore | guida; modulo originale **non acquisito** | codici, descrizioni, DMN, collegamenti, filtro scheda, CSV | REG7, dettaglio, collegamento AD3, export |
| Orchestratore | screenshot, moduli orchestratore e FlowGraph | grafo locale e dei flussi, selezione, legenda, ricerca, zoom | PL1_1, AD3 -> SC1, flussi 5/30, 70 filtri |
| Aggiornamento | guida dell'originale | GitHub ANAC live, cache browser e refresh | unit test su commit, staleness e rate limits; test live |

## Differenze e limiti dichiarati
1. GitHub Pages richiede navigazione tramite hash (es. `#/scheda/AD3`); l'originale usa percorsi normali.
2. Il clone mantiene l'attribuzione dell'autore originale e segnala che si tratta di un'applicazione indipendente, non ufficiale ANAC.
3. Il modulo lazy originale `messaggi-errore-DrrSjoU0.js` non è nel materiale acquisito: la corrispondenza pixel-per-pixel di quella pagina **non è verificata**.
4. Si mantengono protezioni su URL e riferimenti esterni. Le espressioni DMN sono mostrate ma non eseguite.
5. Il codice scaricato con wget è stato usato solo per esame comparativo, non ripubblicato.

## Criterio di rilascio
Il workflow GitHub Actions esegue test unitari, verifica reale dei dati ANAC, collaudo desktop/mobile con Chromium e produzione degli screenshot; pubblica il sito soltanto dopo esito positivo. Il log del browser riporta cinque righe `PASS 1/5` ... `PASS 5/5`.
