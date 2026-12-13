# Terminal provider parity / Parità dei provider terminale

## EN — Offline regression matrix (#123)

These tests cover the local terminal runner's `finished` callback, result and
session identity, using synthetic hooks and PTY events. They are not operational
validation of installed CLIs, provider accounts, real turn timing, or cloud agents.

| Contract | Claude Code | Codex | OpenCode V2 |
| --- | --- | --- | --- |
| Successful completion | **New:** `Stop`, grace period, late notification ignored, exactly one result | **New:** `TurnComplete` (notify), grace period, late notification ignored, exactly one result; notify translation already tested | **Existing:** retained reply on close, plugin success and native/compatibility deduplication. **New:** exactly one result while kept alive and late notification ignored |
| Failed turn | **New:** `StopFailure` overrides pending success | **New:** early clean exit or nonzero exit before completion is a failure; distinct failure notify is not available in this adapter | **Existing:** `TurnError` settles without exit; plugin failure mapping. **New:** local clean exit during error grace preserves failure |
| Interruption | **Existing:** screen recognition. **New:** Esc and a new interruption line settle the task; no dedicated interruption hook | **Existing:** screen recognition. **New:** trusted `Interrupt` hook beats pending completion; screen fallback not exercised at runner level | **Existing:** plugin maps interruption. **New:** `Interrupt` beats pending completion |
| Resume identity | **Existing:** launch flags, transcript existence check. **New:** runner publishes identity only after synthetic transcript exists; same-identity handoff | **Existing:** resume args. **New:** ignore unrelated thread notifications, learn main thread, same-identity handoff | **Existing:** launch/plugin identity, model-change resume. **New:** same-identity handoff without restarting the process |
| Usage unavailable | **Existing:** missing values normalized separately from zero. **New:** completion with no status data | **Existing:** transcript normalization. **New:** completion with no usage hooks | **Existing:** unknown usage normalization and plugin completion despite unavailable usage callback. **New:** runner completion with no usage events |
| Applicability | Terminal CEO and agents supported; Agent SDK is a separate runtime | Terminal agents; CEO and Agent SDK not applicable | Terminal CEO and agents; Agent SDK not applicable |

Existing tests: `server/clis.test.ts`, `server/cliRunner.test.ts`,
`server/cliRunnerOpenCode.test.ts`, `server/boxHelpers.test.ts`,
`server/opencodePlugin.test.ts`, `server/codexUsage.test.ts` and
`server/aiUsage.test.ts`. New cases: `server/cliRunnerParity.test.ts`.

The new suite uses the normal `startCliSession` and `handleHook` interfaces and
fake timers, a synthetic transcript under the test-isolated `SWARM_HOME`, and an
inert PTY. CLI discovery, OpenCode version checks and Codex archive/unarchive
are stubbed. No installed CLI, provider request, account, profile, Box or GitHub
operation is needed. The legacy numeric `SessionResult.costUsd` is not evidence
of measured zero usage; the tests assert that no usage observations are invented.

## IT — Matrice di regressione offline (#123)

I test coprono il callback `finished`, il risultato e l'identità della sessione
del runner terminale locale, tramite hook ed eventi PTY sintetici. Non sono
una validazione operativa delle CLI installate, degli account, dei tempi reali
dei turni o degli agenti cloud.

| Contratto | Claude Code | Codex | OpenCode V2 |
| --- | --- | --- | --- |
| Completamento | **Nuovo:** `Stop`, periodo di attesa, notifica tardiva ignorata, un solo risultato | **Nuovo:** `TurnComplete` (notify), attesa, notifica tardiva ignorata, un solo risultato; traduzione notify già testata | **Esistente:** risposta conservata alla chiusura, successo del plugin e deduplicazione eventi. **Nuovo:** un solo risultato con terminale mantenuto attivo e notifica tardiva ignorata |
| Turno fallito | **Nuovo:** `StopFailure` prevale sul successo in attesa | **Nuovo:** uscita pulita anticipata o con codice non zero prima del completamento; notify di fallimento distinto non disponibile nell'adattatore | **Esistente:** `TurnError` conclude senza uscita; mapping del fallimento nel plugin. **Nuovo:** uscita pulita locale durante l'attesa conserva l'errore |
| Interruzione | **Esistente:** riconoscimento schermo. **Nuovo:** Esc e nuova riga di interruzione concludono il turno; hook di interruzione dedicato non disponibile | **Esistente:** riconoscimento schermo. **Nuovo:** hook `Interrupt` autorizzato prevale sul completamento in attesa; fallback a schermo non testato a livello runner | **Esistente:** mapping nel plugin. **Nuovo:** `Interrupt` prevale sul completamento in attesa |
| Identità al resume | **Esistente:** argomenti di avvio e verifica transcript. **Nuovo:** identità comunicata solo quando esiste il transcript sintetico; riuso della stessa sessione | **Esistente:** argomenti resume. **Nuovo:** notifiche di altri thread ignorate, identificazione thread principale e riuso della sessione | **Esistente:** identità di avvio/plugin, resume al cambio modello. **Nuovo:** riuso della stessa sessione senza riavvio |
| Utilizzo non disponibile | **Esistente:** valori mancanti distinti da zero. **Nuovo:** completamento senza dati di stato | **Esistente:** normalizzazione transcript. **Nuovo:** completamento senza hook di utilizzo | **Esistente:** normalizzazione valori ignoti e completamento plugin anche con callback di utilizzo non disponibile. **Nuovo:** completamento runner senza eventi di utilizzo |
| Applicabilità | CEO e agenti terminale; Agent SDK è un runtime separato | Agenti terminale; CEO e Agent SDK non applicabili | CEO e agenti terminale; Agent SDK non applicabile |

Le suite esistenti sono elencate nella sezione EN; i nuovi casi sono in
`server/cliRunnerParity.test.ts`. Il test usa `startCliSession`, `handleHook`,
timer simulati, un transcript sintetico nello `SWARM_HOME` isolato dei test e
un PTY inerte. Rilevamento CLI, verifica versione OpenCode e archive/unarchive
Codex sono simulati. Nessuna CLI installata, richiesta ai provider, account,
profilo, operazione Box o GitHub è necessaria. Il campo numerico legacy
`SessionResult.costUsd` non prova che l'utilizzo misurato sia zero: i test
verificano che non vengano inventate osservazioni di utilizzo.
