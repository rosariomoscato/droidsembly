# Public availability gate / Controllo disponibilità pubblica

## Italiano

`npm publish` può terminare con successo dopo l'accettazione dell'invio, prima che versione, canale e tarball siano accessibili. Durante beta.3 sono stati osservati circa 19 minuti tra accettazione e disponibilità dei metadati; per un breve intervallo i metadati erano disponibili ma l'URL canonico del tarball rispondeva ancora 404. La causa interna del ritardo npm resta sconosciuta. Il workflow precedente creava subito la release GitHub: il verde non attestava la disponibilità pubblica.

Il nuovo percorso Release, da usare solo su futuri tag approvati che includano gli script, separa questi stati:

1. Dopo gli stessi test/build, prepara un tarball e ne conserva manifest e integrità fuori dal checkout. Conferma che la versione sia ancora assente e fotografa i canali pubblici, incluso `latest`.
2. Esegue lo smoke esistente sul tarball esatto. Pubblica **una sola volta** con il comando normale dalla directory, preservando l'identità Git registrata da npm. Non modifica sorgenti fra pack e publish; il contenuto pubblico deve poi coincidere con il pack verificato.
3. Osserva soltanto endpoint pubblici in lettura: versione e commit attesi, integrità dichiarata, canale atteso, URL canonico del tarball, byte e dimensione esatti. Per una prerelease `latest` deve restare uguale alla fotografia iniziale. Nessuna credenziale o query per aggirare la cache viene usata.
4. Solo gli stati di disponibilità incompleta (404 o canale ancora precedente) vengono osservati ogni 30 secondi entro **cinque minuti complessivi**. Quando i metadati della versione sono visibili, il canale target può essere quello atteso oppure ancora identico alla fotografia iniziale, inclusa l'assenza se era già assente. Un valore diverso o la scomparsa di un canale prima presente fermano subito il controllo, senza ulteriori attese: non sono classificati come semplice propagazione. Errori HTTP, cambio identità/integrità, URL esterni o modifica di `latest` fermano il controllo. Non vengono ripetuti test, build, pubblicazione o modifiche ai dist-tag. I timeout dei job esistenti restano 20 minuti e le assertion/soglie originali dei test non cambiano.
5. Quando tutti i controlli passano, conserva il tarball scaricato ed esegue su di esso lo smoke originale. **Solo allora** crea la prerelease/release GitHub. Artifacts e report di osservazione sono conservati anche in caso di fallimento tramite upload artifact.

### Se la verifica fallisce dopo l'invio

**Il pacchetto potrebbe essere già accettato, già pubblico o diventare pubblico successivamente.** Non ripubblicare la versione, non spostare tag, non rilanciare automaticamente Release e non forzare i canali. Conservare log/artifact `publication-<tag>`, `before.json`, `availability.json`, pack e tarball; verificare separatamente lo stato pubblico in sola lettura. L'assenza di release GitHub non significa assenza di pubblicazione npm.

Il budget di cinque minuti è una scelta conservativa, **non una garanzia che npm elabori ogni invio entro quel tempo**: un ritardo come quello della beta.3 farebbe fallire esplicitamente questo gate invece di produrre un verde prematuro. Una successiva conferma pubblica va registrata separatamente; l'eventuale creazione della release GitHub richiede una decisione dedicata senza ripetere l'invio npm.

### Verifica successiva in sola lettura

Dopo un timeout per disponibilità incompleta, estrarre l'artifact originale in una directory e conservare `before.json`, `availability.json`, `pack.json` e il tarball esatto del pack. Da un checkout contenente il nuovo strumento, eseguire esplicitamente:

```sh
node scripts/verify-npm-publication.mjs follow-up "<directory-evidenza-originale>" "<nuova-directory-risultati>"
```

La directory dei risultati non deve esistere (la directory padre deve esistere). Lo strumento verifica la corrispondenza fra report fallito, fotografia e pack conservato, senza ricostruire il pacchetto né usare il commit del checkout corrente come identità. Un report precedente con errore di identità, integrità o altro errore diverso dal timeout non è idoneo. Conservare anche il nuovo `availability.json`, che registra gli hash SHA-256 del report, della fotografia e del tarball originali.

Ogni invocazione osserva gli stessi endpoint pubblici per al massimo cinque minuti: `canonical-public-artifact-and-channels-verified` (exit 0, con `public.tgz`), `public-availability-incomplete-do-not-republish` (exit 1, ancora incompleto) oppure `public-verification-failed-do-not-republish` (exit 1, errore o discordanza). Non sovrascrive risultati precedenti. Se il canale target o `latest` per una prerelease sono cambiati in modo inatteso, il controllo fallisce; non ricostruisce stati intermedi del registro. Per un ulteriore controllo esplicito dopo un timeout usare ancora l'evidenza originale e un'altra directory nuova.

La verifica non esegue lo smoke del pacchetto scaricato, non modifica il risultato storico di Release e non continua il workflow. Lo smoke isolato del `public.tgz` e qualsiasi eventuale azione di release richiedono una valutazione separata. Nessuna ripubblicazione, modifica di tag o distribuzione è autorizzata.

Non usare il workflow Release per provare questi script. I test `scripts/npmPublication.test.ts` usano esclusivamente risposte sintetiche, byte fittizi e orologio simulato, senza chiamate npm reali, attese reali, AI o dati dell'ufficio. La nuova logica non è stata eseguita su una pubblicazione reale durante la sua preparazione. Vecchi tag beta.2/beta.3 restano immutabili e non vanno riutilizzati con questo workflow modificato.

## English

Accepted upload is not the same as public availability. The gate snapshots the unpublished identity and current channels, smokes the packed artifact, publishes exactly once, then uses unauthenticated read-only requests to verify version/commit, integrity, expected channel, unchanged `latest` for prereleases, and exact canonical tarball bytes. Only incomplete availability is observed at 30-second intervals within a fixed five-minute budget. Other HTTP/identity/integrity failures stop immediately. Existing job/test deadlines and assertions remain unchanged.

Once version metadata is visible, a target channel that is not yet expected must exactly match its pre-publish snapshot (including absence if originally absent). An unrelated version or disappearance of a previously present channel fails immediately without further sleep/retry; it is not treated as propagation delay. This detects observed changes, not every intermediate registry state.

The downloaded public artifact must pass the original installed smoke before GitHub release creation. Evidence is uploaded even after failure. A failed post-publish gate does **not** undo publication or make rerunning Release safe: the upload may complete later. Never republish an existing version or change immutable tags. Inspect later availability separately and explicitly decide any remaining GitHub release action without another npm publish. A delay like beta.3's would deliberately fail this conservative gate, not be disguised as success. Offline synthetic tests are not evidence of a new live publication; this preparation does not authorize any tag, publication or real-office update.

### Separate read-only follow-up

After an incomplete-availability timeout, extract the retained original artifact into a directory containing `before.json`, `availability.json`, `pack.json`, and the exact packed tarball. From a checkout containing the new tool, explicitly run:

```sh
node scripts/verify-npm-publication.mjs follow-up "<original-evidence-dir>" "<new-output-dir>"
```

The output directory must not exist (its parent must exist). The tool checks that the original failed report, snapshot and retained pack agree, using the recorded identity instead of rebuilding or using the current checkout's commit. A prior identity, integrity or other non-timeout failure is not eligible. Retain the new `availability.json`, which records the SHA-256 hashes of the original report, snapshot and tarball.

Each invocation observes the same public endpoints for at most five minutes. Its outcomes are:

- `canonical-public-artifact-and-channels-verified` (exit 0): exact canonical bytes saved as `public.tgz`.
- `public-availability-incomplete-do-not-republish` (exit 1): availability still incomplete.
- `public-verification-failed-do-not-republish` (exit 1): hard mismatch or verification error.

Invalid input or existing output is refused before observation. Unexpected target channel changes or changes to `latest` for a prerelease stop verification; it cannot reconstruct intermediate registry states. To explicitly check again after another timeout, use the original evidence and a different new output directory. No previous results are overwritten.

This verifies public identity, bytes and channels only. It neither runs installed smoke on the downloaded tarball nor changes the historical Release result or automatically continues the workflow. Isolated smoke of `public.tgz` and any remaining release action require separate consideration; there is no authorization to republish, move tags, or deploy.
