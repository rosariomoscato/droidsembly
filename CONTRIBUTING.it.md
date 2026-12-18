# Contribuire a Droidsembly

[English](CONTRIBUTING.md) · **Italiano**

Droidsembly è un fork di [CubeFarm di Leon van Zyl](https://github.com/leonvanzyl/cubefarm), mantenuto da [Rosario Moscato](https://github.com/rosariomoscato). Sono benvenuti contributi al codice, documentazione, traduzioni, accessibilità e usabilità desktop/mobile.

## Segnalazioni e proposte

Usa i [moduli per issue in italiano o inglese](https://github.com/rosariomoscato/droidsembly/issues/new/choose). Cerca prima nelle issue esistenti e inserisci un solo problema o proposta per issue. Per un bug indica versione installata, ambiente, passaggi per riprodurlo, risultato atteso e ottenuto. Se nessun modulo è adatto, puoi aprire un'issue libera.

Le issue sono pubbliche: rimuovi credenziali, informazioni di progetti privati e dati personali da testo, log e screenshot; non allegare file completi di stato/configurazione. Per dettagli sensibili o sospette vulnerabilità usa prima il modulo contatti sul [sito](https://droidsembly.com), senza credenziali né dettagli pubblici di sfruttamento. Se GitHub Issues non è disponibile, il modulo contatti è anche il canale alternativo per i feedback. Non occorre avviare agenti a pagamento o modificare dati reali per segnalare un problema.

Prima di una modifica sostanziale, apri una discussione tramite issue per concordare l'ambito. Per una proposta descrivi il problema che vuoi risolvere e il comportamento desiderato.

## Preparare l'ambiente

Segui il [README italiano](README.it.md#installa-questo-fork) per requisiti, compilazione e demo isolata. Usa un checkout di sviluppo separato, una cartella `DROIDSEMBLY_HOME` dedicata e porte libere su loopback; per `npm run dev`/`npm run demo` servono una porta server e una porta Vite separate. Non usare i default dell'ufficio reale 4317/5317 né una home esistente; la [guida operativa](docs/how-it-works.md#current-defaults-and-compatibility) mostra un esempio sicuro. La demo usa GitHub e agenti simulati; non richiede richieste AI reali.

La [guida tecnica inglese](CONTRIBUTING.md#run-it-from-source) descrive launcher e sviluppo con ricaricamento automatico. I launcher possono aggiornare il proprio checkout: leggine il funzionamento prima di usarli. Gli agenti che lavorano sul repository devono seguire anche [CLAUDE.md](CLAUDE.md); i suoi esempi npm storici si riferiscono al pacchetto upstream `cubefarm`, non a Droidsembly.

## Pull request e verifiche

- Crea un branch mirato da `dev` di questo fork e apri la PR verso `dev`, descrivendo cosa cambia e perché. Soltanto la promozione approvata di `dev` per una release va verso `main`; vedi [flusso e transizione dei branch](docs/BRANCH_WORKFLOW.md).
- Mantieni la copertura inglese/italiana, l'accessibilità e la compatibilità desktop/mobile.
- Riporta i controlli eseguiti e gli eventuali fallimenti. Per modifiche visive allega screenshot ottenuti in demo isolata.
- Prima di una PR devono passare in locale `npm run typecheck`, `npm test` e `npm run build`, salvo il [fallback autorizzato dal titolare per le bozze verso `dev`](docs/BRANCH_WORKFLOW.md#italiano-validazione-ospitata-prima-della-bozza). In PowerShell usa `npm.cmd`.
- I test devono essere offline, senza provider AI o repository reali e senza usare la home dati dell'installazione personale. I test e2e sono facoltativi: eseguili solo quando richiesti dall'issue.
- GitHub Actions (`.github/workflows/ci.yml`) esegue `npm ci`, `npm run typecheck`, `npm test`, `npm run build` e lo smoke del pacchetto demo per le PR verso `dev`/`main` e i push su entrambi. Ubuntu usa Node 24 ed è sempre eseguito; per modifiche sensibili al sistema si aggiungono Windows Node 24, macOS Intel nativo Node 24, macOS ARM64 nativo Node 24 e la copertura aggiuntiva Windows Node 22. Le PR verso `dev` che toccano solo client/e2e/documentazione possono saltare i job Windows/macOS secondo il filtro dei percorsi esistente; uno skip non è una nuova verifica della piattaforma. Push, esecuzioni manuali e promozioni verso `main` eseguono i job OS.
- `npm run test:e2e` è uno smoke test Playwright locale e facoltativo, non parte della CI. È l'entry point browser: prima del comando, prepara una home temporanea dedicata e una porta libera con `E2E_PORT`, poi cancella le variabili canoniche ereditate `DROIDSEMBLY_HOME`/`DROIDSEMBLY_PORT` oppure impostale agli stessi valori; la configurazione imposta solo gli alias legacy `SWARM_HOME`/`SWARM_PORT`, che altrimenti perdono contro i canonici. Non usare 4317/5317. Lo smoke del pacchetto usa demo e agenti simulati; la validazione di login/provider reali Claude, Codex o OpenCode e del cloud è separata e limitata alle guide di validazione pertinenti.

La CI di main della beta.2 ha superato i cinque ambienti, ma #39/#42 restano in monitoraggio e #109 irrisolta. Consulta le [note della release](https://github.com/rosariomoscato/droidsembly/releases/tag/droidsembly-v0.5.0-beta.2); una CI verde non dimostra risolti tutti i precedenti fallimenti intermittenti o gli FPS.

Dettagli su test, browser degli agenti e struttura del codice: [Testing](CONTRIBUTING.md#testing) e [Architecture](CONTRIBUTING.md#architecture).

## Release

Al 24 novembre 2026 `droidsembly@0.5.0-beta.2` è [pubblicata su npm](https://www.npmjs.com/package/droidsembly) su `next`; `latest` resta `0.5.0-beta.1`. Il comando pubblico è `droidsembly`. L'entry canonico è `bin/droidsembly.js`; `bin/cubefarm.js` resta come wrapper per compatibilità.

La pubblicazione OIDC è configurata e validata per questo fork e `release.yml`. Il workflow beta.2 resta fallito per il timeout di disponibilità post-publish; la verifica successiva dei byte canonici e lo smoke pubblico sono riusciti. Non rilanciare Release per riparare metadati di una versione già pubblicata. Tag, pubblicazione npm ed esecuzione del workflow richiedono autorizzazione esplicita del maintainer. Vedi la [guida alle release](docs/NPM_RELEASE.md).

La CI controlla PR verso `dev`/`main` e push su entrambi; una promozione verso `main` richiede tutti e tre i sistemi. Il controllo obbligatorio `branch policy` ammette verso `main` solo il branch `dev` di questo repository. Nessun merge o push pubblica automaticamente su npm. `main` rimane il branch predefinito, senza cambiare i launcher esistenti.

## Licenza e attribuzioni

Il codice del progetto è distribuito con [licenza MIT](LICENSE). Conserva l'attribuzione originale a Leon van Zyl e le licenze dei componenti di terze parti. [Crediti nel README](README.it.md#crediti-e-licenza).
