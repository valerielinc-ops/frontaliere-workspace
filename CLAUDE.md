# Workspace frontaliereticino.ch

Regole essenziali caricate a ogni sessione. Cronologia, misure e procedure
estese sono in `.agents/references/workspace-operational-details.md`: leggine
solo la sezione pertinente quando una regola qui sotto non basta.

## Avvio e confini

- Apri Codex, Claude Code, Gemini, Grok, Copilot o Antigravity da
  `~/Projects/frontaliere`, non da un repo figlio e non da `~/Projects`. I path
  in questo file sono relativi a questa root.
- Per una diagnosi in sola lettura puoi usare i checkout esistenti. Prima di
  modificare un repo, crea o riusa un worktree dedicato basato sul suo
  `origin/main` aggiornato e avvia l'agente dentro quel percorso. Non partire
  da un branch locale sporco/stale né dal worktree nativo del provider quando
  materializza un checkout completo del sito o del corpus.
- I repo figli restano indipendenti: ciascuno ha `.git`, branch e PR propri; la
  root li esclude dal proprio git.
- Prima di lavorare dentro un repo figlio, leggi anche le sue istruzioni locali.
- Il lavoro che attraversa i repo e' normale, ma il loro confine e' HTTP: non
  creare import diretti tra sito e corpus.

## Repository

| Cartella | Origin | Ruolo |
|---|---|---|
| `frontaliere-si-o-no/` | `valerielinc-ops/frontaliere-si-o-no` | Sito, SPA e sorgente del package articoli/engine. |
| `frontaliere-articles/` | `consolatoliechtenstein-art/frontaliere-articles` | Mirror pubblicatore del corpus e dell'API dati. |
| `frontaliere-reddit-devvit/` | `consolatoliechtenstein-art/frontaliere-reddit-devvit` | App Devvit indipendente per pubblicare i nuovi articoli su Reddit. |
| `frontaliere-operator/` | `valerielinc-ops/frontaliere-operator` | Repository operativo privato. |

Corpus e Devvit stanno sull'account `consolatoliechtenstein-art` (l'account
`nanakokyobashi-rgb` e' sospeso dal 2026-11-29 e dismesso: il nome compare solo
in riferimenti storici). L'identita' del corpus vive in un solo punto,
`config/corpus-identity.json` (stesso schema di
`frontaliere-si-o-no/scripts/lib/corpus-identity.json`), letta dagli strumenti
della root tramite `bin/corpus-identity.mjs`: se l'account cambia si modifica
quel file, non gli strumenti. Gli shard uri/vaud/vallese restano su
`valerielinc-ops`.

`frontaliere-operator/` usa linked worktree e documenta nel repository privato
il proprio percorso di review e squash merge.

Il clone del sito sul laptop principale e' completo, non shallow; sul Mac host
agenti (MacBook Pro 2017) e' parziale `blob:none`, con prefetch orario spento
(vedi `Host agenti remoto` nel riferimento). Non applicare le vecchie ricette
`--no-thin --force` o altri workaround da clone shallow senza prima verificare
`git rev-parse --is-shallow-repository` e `git config remote.origin.partialclonefilter`.

## Confine sito-corpus

- Il sito consuma JSON pubblicato via HTTP; non importa
  `frontaliere-articles/content/**` a build time.
- La sorgente del codice condiviso e' `frontaliere-si-o-no/packages/articles`.
  Le modifiche all'engine si fanno li' e poi scendono nel repo pubblicatore.
- Il repo `frontaliere-articles` pubblica `dist/api/` su GitHub Pages/R2 e
  notifica il sito. I workflow dei due repo possono divergere: prima di
  modificare mirror o deploy, leggi la sezione `Stato del mirror` del riferimento.
- `SiteShellContract` attraversa il confine senza un import verificabile. Se
  cambia il contratto, aggiorna e verifica nello stesso giro anche la meta'
  `host/` del repo pubblicatore.
- Leggi `dist/api/manifest.json` per primo: `commit` identifica lo stato del
  corpus e `counts` permette di rilevare un set troncato.

Non clonare i circa 100 repo shard `frontaliere-<cantone>-<locale>` o
`frontaliere-articoli*-<locale>`: sono target di deploy generati da 20-26 GB.
Per ispezionarli usa GitHub API o la superficie pubblicata.

## Credenziali e produzione

- I secret vivono in Firebase Remote Config, progetto `frontaliere-ticino`.
  Non copiarli in file del repository o nell'output della sessione.
- Il service account e' in
  `~/.config/frontaliere/sa-frontaliere-ticino.json` e ha poteri equivalenti a
  un owner di produzione. Non eseguire comandi `gcloud`/`firebase` distruttivi
  senza avere risolto esattamente target ed effetto.
- Quando servono le variabili, dalla root usa `source bin/rc-env.sh`. Il loader
  Remote Config -> env e'
  `frontaliere-articles/generator/scripts/load-rc-env.mjs`: un nuovo parametro
  deve essere aggiunto alla sua mappa `RC_TO_ENV`.
- Una variabile gia' presente non viene sovrascritta dal loader; `bin/rc-env.sh`
  aggiunge il controllo di successo che il loader, deliberatamente fail-open,
  non esegue.
- `bin/rc-env.sh` controlla prima che il loader e i moduli che importa siano
  sul disco: nel checkout sparse del corpus aggiunge da solo quelli tracciati
  che mancano (`git sparse-checkout add`, nessun contenuto cambia) e nomina
  quelli che non riesce a riportare. Ogni suo fallimento esce con una riga `✖`
  che dice la causa; `bin/gh-consolato` e il launcher del coordinator riportano
  quelle righe.
- Il PAT dell'owner del corpus (`consolatoliechtenstein-art`) vive nel namespace
  `firebase-server` di Remote Config, chiave `GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART`
  (senza scadenza; namespace e chiave sono in `config/corpus-identity.json`). Lo
  legge solo il coordinatore launchd di quell'identita'
  (`bin/github-coordinator-server-auth.mjs`) e lo tiene in memoria: non passa
  dal template client, dal portachiavi della cache ne' da file. Il PAT
  `GITHUB_PAT_NANAKO` e' morto (403 suspended) e non va piu' usato.
- Il launcher del coordinator conserva token e webhook secret caricati da Remote
  Config nel portachiavi di macOS (servizio
  `ch.frontaliere.github-coordinator.rc-cache`): per 24 ore un riavvio non
  richiede rete ne' Remote Config, e se Remote Config non risponde usa anche
  una voce piu' vecchia. Dopo una rotazione del token forza il refresh con
  `FRONTALIERE_GH_RC_REFRESH=1` (o `--refresh-remote-config`); un valore gia'
  presente nell'ambiente vince sempre e non viene salvato;
  `FRONTALIERE_GH_RC_CACHE=0` spegne la cache.

Per dettagli su ruoli, autenticazione o recupero della chiave, leggi la sezione
`Credenziali` del riferimento prima di agire.

## Candidature automatizzate

Quando un blocco impedisce una candidatura automatizzata, correggi la causa
condivisa per tutti gli utenti e i portali interessati, senza eccezioni per ID
o interventi validi solo sul caso osservato. Verifica il contratto sulla fonte
nativa e conserva `unknown` quando fatti o conferma d'invio non sono dimostrati:
non inventare fatti personali né dichiarare invii senza prova. Ogni recovery
deve avere tentativi limitati e backoff coerente con la causa, essere idempotente
e impedire invii duplicati, rispettando approvazioni e fatti richiesti al
candidato. La fix è completa dopo merge, pubblicazione dei componenti coinvolti
e prova reale del caso originario compatibile con lo stato corrente, senza
reinviare candidature già inviate o dall'esito incerto. Un blocco esterno o una
risposta ancora necessaria restano espliciti, senza promettere autonomia totale.

## Esperimenti e feature flag

- Gli esperimenti futuri degli agenti devono passare sempre da Firebase,
  usando Firebase Remote Config per flag, rollout e assegnazione delle
  varianti (e Firebase Analytics per la misurazione quando serve). Non usare
  PostHog per creare nuovi esperimenti, assegnare varianti o decidere il
  comportamento prodotto.
- Ogni nuovo flag deve avere un default locale sicuro e una strategia esplicita
  di `fetchAndActivate`/attivazione Remote Config prima di essere usato in
  produzione; non si introducono fallback sperimentali a PostHog.
- Il codice PostHog esistente può essere letto per compatibilità o telemetria
  storica, ma non va esteso come sistema di esperimenti senza una richiesta
  esplicita del proprietario.

## Gate PII locale

- La blocklist PII primaria è un file non tracciato, per-clone, in `info/pii-blocklist.txt` sotto la directory Git comune. Nei linked worktree `.git` è un file: non usare mai il percorso letterale `.git/info/pii-blocklist.txt`.
- Per ogni scan risolvi sempre il path con `BL="$(git rev-parse --git-path info/pii-blocklist.txt)"`. Se il file manca in un repo sotto questo workspace, il gate collega automaticamente il fallback centrale della root nel common dir Git: non copia la blocklist nel worktree e non la committa.
- Il fallback centrale resta non tracciato in `info/pii-blocklist.txt` sotto la directory Git comune della root del workspace. Se manca, è fuori dal workspace, o non è un file valido, il gate si ferma e chiede al proprietario.

## Deleghe Codex per il backlog

- Passa al fixer una scheda ratificata con issue e repo, causa ed evidenza, file
  o confini autorizzati, risultato atteso e verifica misurabile. Usa
  `bl-fixer-lite` per cambi meccanici con causa nota e fino a tre file.
  Riserva `bl-fixer` a invarianti, dati di produzione e cambi coordinati.
  Per una causa ancora ignota, fai prima una diagnosi circoscritta e ratifica
  la scheda. Se il fixer incontra una nuova causa, deve estendere lo scope o
  resta in attesa di un evento, fa checkpoint al padre con evidenza e prossima
  azione. Conserva test, review e percorso di merge.
- Quando la delega è prevista, scegli il ruolo in base al compito. I profili
  Codex di progetto in `.codex/agents/` fissano modello ed effort al momento
  della delega, sul Mac locale o sull'host remoto che esegue il thread:
  - `bl-scout` e `bl-verifier`: GPT-6 Luna low per inventario e rimisura.
  - `bl-fixer-lite`: GPT-6.1 Terra low per fix meccaniche circoscritte.
  - `bl-planner`: GPT-6.2 Sol low per diagnosi circoscritta e scheda.
  - `bl-fixer`: GPT-6.2 Sol medium per implementazione complessa.
  Usa il ruolo specifico invece di un worker generico per questi compiti.
  Se la diagnosi rimane inconcludente dopo una verifica concreta, riporta
  evidenza e dubbio al padre, che decide se serve un profilo superiore.
  Per il coordinamento puro tieni basso il reasoning. Conserva le review
  specialistiche richieste. Il criterio è capacità rispetto al costo per
  task, con verifica locale del consumo per issue risolta.
- Attendi il risultato del subagente con `wait_agent` e un timeout fino a
  60 secondi quando non c'è altro lavoro indipendente. Dopo un timeout puoi
  attendere di nuovo sullo stesso figlio. Usa `list_agents` per riconciliare
  lo stato quando manca un aggiornamento atteso. Usa `followup_task` per
  lavoro nuovo e circoscritto. Per PR, CI e deploy applica la subscription del
  coordinatore qui sotto, con un solo listener per attesa.

## Coordinatore GitHub locale

- Le chiamate GitHub degli agenti passano dal coordinatore condiviso in
  `bin/github-coordinator.mjs`; lo shim comune e' `~/.local/bin/gh`.
- Gli agenti non devono usare canali GitHub esterni al coordinatore: niente REST
  o GraphQL diretto (`fetch`, SDK, `curl`, `wget`), pagine UI/browser GitHub,
  Actions dispatch dalla UI o polling HTML, nemmeno come workaround per timeout
  o rate limit. Il REST interno al coordinatore e' consentito: l'agent deve
  invocare solo `gh ...` tramite lo shim oppure `bin/gh-frontaliere ...`.
- Per Actions non auto-rilanciate usa `gh workflow run`, `gh run list` e
  `gh run view` attraverso il coordinatore; `deploy.yml` e
  `deploy-publish.yml` sono esclusi dalla regola e seguono la guardia dedicata
  più sotto. Non trasferire dispatch o polling nel browser e non usare
  `gh pr checks --watch` o `gh run watch`. Se una richiesta va in timeout o
  quota, controlla
  `bin/gh-frontaliere status`, lascia applicare backoff/coda e ritenta tramite
  lo stesso processo; non cambiare canale.
- Per attendere lo stato di una PR, workflow o deploy usa le subscription
  event-driven: `bin/gh-frontaliere events subscribe ...` seguito da
  `bin/gh-frontaliere events listen <subscription-id>` gestito dal supervisor
  dell'agent. Non eseguire loop di `gh run view`, `gh pr view` o `gh pr checks`.
  Esempio: `bin/gh-frontaliere events subscribe --repo owner/repo --resource pull_request --number 42 --wait-for merged,failed --agent-id <id>`.
  Il listener riceve l'evento normalizzato e invia l'ack; la subscription e gli
  eventi pendenti sopravvivono al riavvio del daemon. La risposta di `subscribe`
  espone `expiresAt`, `remainingMs`, `waitState`, `estimatedWaitMs` e il livello
  di confidenza storico: l'ETA è informativa, la scadenza è il vero limite
  operativo. `nextAction` indica l'unica azione ammessa per il supervisor.
- Il supervisor deve trattare una subscription attiva come `waiting-external`,
  non come goal bloccato: dopo `subscribe` avvia un solo `events listen`, svolge
  altro lavoro e attende il callback. Non ripetere `gh pr view`, `gh run view`,
  `gh pr checks` o `events status` per fare polling. Alla scadenza il listener
  riceve `event_subscription_expired` e il goal va marcato `timed-out` con la
  prossima azione esplicita; una sola riconciliazione è ammessa solo se il
  coordinatore segnala un webhook mancante.
- I workflow `deploy.yml` e `deploy-publish.yml` del sito sono auto-rilanciati
  dal loro ciclo: il coordinatore rifiuta agli agenti sia `gh workflow run`
  sia il POST REST equivalente, per evitare una seconda run nella coda. Per una
  recovery manuale del proprietario, dopo avere verificato repo, ref e motivo,
  è ammesso soltanto l'override esplicito
  `FRONTALIERE_OWNER_DEPLOY_DISPATCH=I_UNDERSTAND_DEPLOY_DISPATCH gh workflow run ...`;
  il valore non va mai aggiunto a uno script agentico o a un workflow.
- Il coordinatore (e l'hook `bin/github-api-policy.mjs`) rifiuta
  `gh pr update-branch`, `gh api -X PUT repos/<o>/<r>/pulls/<n>/update-branch`
  e la mutation GraphQL `updatePullRequestBranch` su sito e corpus: producono un
  merge web-flow che cambia la HEAD, cancella le run e invalida le review
  (`frontaliere-si-o-no/AGENTS.md:71`, niente merge di main per profilassi). Con
  un conflitto reale usa `git merge-tree` e un merge locale. Override solo del
  proprietario: `FRONTALIERE_OWNER_UPDATE_BRANCH=I_UNDERSTAND_UPDATE_BRANCH`;
  non va aggiunto a script agentici o workflow.
- Usa `bin/gh-frontaliere events summary` o `events status` (compatto di
  default; `--full` solo per diagnosi) per un controllo sintetico di pending,
  listener orfani, duplicati ed ETA. Anche `bin/gh-frontaliere status` è
  compatto di default: evita `--full` nei cicli dell'agent. Se
  `sharedObserverRecommended` è
  `true`, non creare un altro osservatore per lo stesso target: il supervisor
  deve riutilizzare/accorpare l'osservazione già presente. Una subscription
  identica viene rifiutata con `event_duplicate_subscription` e restituisce
  `existingSubscriptionId`; `--allow-duplicate` è riservato a un osservatore
  realmente indipendente e va motivato nel contesto dell'agent. Due attese sullo
  stesso target ma con `waitFor` diversi restano interessi distinti e non vanno
  accorpate.
- Per ripulire residui usa prima `bin/gh-frontaliere events gc` in dry-run. Solo
  `events gc --apply` rimuove duplicati vecchi senza listener e senza eventi
  pending; gli orfani unici restano protetti, salvo l'opzione esplicita
  `--include-unique`.
- Il daemon archivia da solo le subscription senza listener (10 minuti dopo
  l'avvio): scadute con pending subito, con pending da oltre 1 ora, in attesa
  da oltre 6 ore se riconciliabili. L'archivio è senza perdita: `events listen`
  sullo stesso id la ripristina con i suoi pending (e la riconcilia se non ne
  ha); `events show` risponde `nextAction: listen_to_revive`. Un `subscribe`
  non si aggancia più a un observer condiviso con eventi pending e nessun
  listener: ne crea uno nuovo e lo riconcilia.
- Ogni subscription `pull_request` su un numero riceve anche `conflict`,
  qualunque sia `--wait-for`. Quando la base avanza (PR mergiata o run avviata
  da un push) il daemon rilegge le PR seguite con listener sulla stessa base
  (ritentando se `mergeable` è ancora `null`) ed emette `conflict` una volta
  per head: un conflitto arriva senza che nessuno debba fare polling.
- L'ingress GitHub si avvia con `bin/github-webhook` e deve stare dietro TLS e
  un tunnel/reverse proxy pubblico; il coordinatore verifica sempre
  `X-Hub-Signature-256` con `FRONTALIERE_GH_WEBHOOK_SECRET`. Gli eventi webhook
  sono deduplicati per `X-GitHub-Delivery` e consegnati at-least-once.
- La configurazione pubblica attuale usa Cloudflare Tunnel sotto
  `frontaliereticino.ch`: `https://gh-default.frontaliereticino.ch/github/webhook`
  inoltra alla porta locale `18787`. Il receiver e' un launch agent macOS
  persistente (`ch.frontaliere.github-webhook-default`); non mettere il token
  del tunnel o il secret webhook nei repository. Il webhook del corpus
  `consolatoliechtenstein-art/frontaliere-articles` punta allo stesso URL e agli
  stessi eventi del sito; le sue route sono in `config/github-event-routing.json`
  (identita' `default`). Il receiver `gh-nanako` (porta `18788`) e' dismesso.
- GitHub consegna ogni webhook a un solo URL, quindi ogni Mac con un
  coordinatore ha un proprio webhook. Il Mac host agenti aveva un suo tunnel
  (`com.cloudflare.cloudflared`) con `https://gh-default-agenti.frontaliereticino.ch/github/webhook`
  registrato come webhook separato con lo stesso secret (dal 2026-10-05): dal
  2026-12-05 quel nome non si risolve piu' in DNS, nessun repo ha piu' quel
  webhook e l'host non risponde via SSH; finche' non si ricrea tunnel e webhook
  le attese li' passano solo dalla riconciliazione periodica. In alternativa a un tunnel il receiver puo' inoltrare le
  consegne a un altro Mac via Tailscale con `--relay
  http://<IP Tailscale>:<porta>/github/webhook`, mentre il ricevente ascolta
  anche su quell'IP con `--extra-host`; il coordinatore deduplica per
  delivery. Se `webhookEvents` resta 0, le attese passano solo dalla
  riconciliazione periodica.
- Se un webhook manca, solo il coordinatore può eseguire una riconciliazione
  una-shot con `bin/gh-frontaliere events reconcile <subscription-id>`; non è un
  permesso per l'agent di riprendere il polling.
- `gh auth git-credential get|store|erase` (il credential helper di git) va
  diretto al `gh` reale, senza passare dal socket: nessun token nel protocollo
  del coordinatore e `git push` funziona nei worktree senza ripieghi.
- `gh` resta il comando compatibile da usare normalmente: la coda, le corsie
  di concorrenza (16 letture API, 6 processi `gh`, 2 trasferimenti lunghi,
  mutation serializzate a 1 s; tetto globale 16 ridotto automaticamente con
  poco margine di rate limit), lo scheduling equo fra agenti, la
  deduplicazione delle letture, la cache breve invalidata per repo e il
  backoff sono applicati prima del binario reale. Non invocare direttamente
  `/opt/homebrew/bin/gh` o `curl https://api.github.com`. `status` espone
  corsie, attese in coda e budget dei limiti secondari; `status --full` anche
  i tipi di comando più frequenti.
- Il metodo di `gh api` segue la regola del `gh` reale, in locale come in CI:
  senza `-X` e' GET, ma diventa POST appena ci sono parametri
  (`-f`/`-F`/`--field`/`--raw-field`). Una lettura con parametri (filtri,
  `search/issues -f q=...`, paginazione) vuole `-X GET` esplicito.
- `gh pr checks --watch` e `gh run watch` sono vietati: un solo osservatore
  condiviso deve seguire una PR o una run. Controlla il daemon con
  `bin/gh-frontaliere status` (oppure
  `--compact` esplicito).
- I coordinatori `default` e `consolatoliechtenstein-art` sono servizi launchd
  persistenti con label `ch.frontaliere.github-coordinator-default` e
  `ch.frontaliere.github-coordinator-consolatoliechtenstein-art` (solo il primo
  ha un receiver webhook; il secondo autentica con il PAT del namespace server e
  non riceve eventi). L'identita' `nanako` e' dismessa (plist in
  `~/Library/LaunchAgents/disabled-20261205/`). Il launcher carica Remote Config
  anche quando un client deve avviare il daemon automaticamente. launchd non
  esegue `bin/` della root ma una release congelata
  (`~/.local/share/frontaliere/github-coordinator/current`): modificare `bin/`
  non riavvia più coordinator e receiver. Dopo il merge di una modifica agli
  script esegui `bin/github-coordinator-release deploy` (release di
  `origin/main`, symlink atomico, riavvio uno alla volta con verifica di owner
  e ping); `status` mostra release e PID. Dove e' installato
  `bin/workspace-autoupdate install` (Mac host agenti) lo fa un launch agent
  ogni 15 minuti, insieme al fast-forward del checkout root; il log e' in
  `~/Library/Logs/frontaliere/workspace-autoupdate.log`. Non avviare copie del coordinator
  fuori da launchd: il processo supervisionato resta in standby finché l'owner
  estraneo non esce.
- Per una diagnosi sintetica senza auto-avvio usa
  `bin/gh-frontaliere health --alert-only` (oppure
  `bin/github-coordinator-health`). Deve risultare un solo processo per
  identità, socket raggiungibile, protocollo aggiornato e secret configurato;
  duplicati/orfani sono warning separati. Il controllo è locale e non chiama
  GitHub.
- Le cancellazioni di run Actions (`gh run cancel` oppure il POST al relativo
  endpoint, `cancel` e `force-cancel`, anche il POST implicito di `gh api` con
  `-f`/`-F`/`--input` senza `-X`) richiedono sempre due passaggi: la prima richiesta viene bloccata e
  produce un `request_id`; l'agent deve fermarsi e chiedere al proprietario una
  seconda conferma, senza invocare autonomamente il comando di conferma. Dopo
  aver verificato target e comando, il proprietario esegue da un terminale
  interattivo `bin/gh-frontaliere confirm-cancel <request-id>` e digita la frase
  esatta mostrata. Le richieste pendenti scadono dopo 5 minuti e non passano da
  REST o UI GitHub. Il token GitHub non distingue agent e proprietario: il
  terminale interattivo e la verifica esplicita sono quindi il confine operativo
  della seconda approvazione.
- Daily-brief bloccata dal proprietario dal 25/10/2026: non riattivare
  `send-daily-brief.yml`, non cambiare `ENABLE_DAILY_BRIEF` né il file di blocco
  senza istruzione esplicita del proprietario nella conversazione.
- In caso estremo il daemon puo' usare una corsia anonima separata, solo per
  letture REST pubbliche e solo dopo `x-ratelimit-remaining: 0` autenticato.
  Ha un budget locale conservativo di 45 richieste/ora; non vale per GraphQL,
  search, mutation o percorsi privati.
- I hook vengono caricati all'avvio della sessione: dopo questa modifica le
  sessioni Codex/Claude gia' aperte vanno riavviate. Verifica con `command -v
  gh` e `bin/gh-frontaliere status`.
- I token restano nel keychain/ambiente e non entrano nel protocollo del socket,
  nei log o negli artifact. `bin/gh-consolato` seleziona la coda separata
  dell'identita' dell'owner del corpus (quota condivisa con la CI del corpus:
  letture, PR e commenti con `gh` normale); non usarla per distribuire il carico.

## Comandi e worktree

Il supervisor e il futuro dispatcher usano il resource guard per i lanci
LLM non interattivi gestiti dal workspace. Per esempio, da un worktree:

```bash
node ~/Projects/frontaliere/bin/agent-resource-guard.mjs --run-llm -- codex exec 'Prompt di esempio'
node ~/Projects/frontaliere/bin/agent-resource-guard.mjs --run-llm -- claude -p 'Prompt di esempio'
```

I lanci gestiti condividono due slot tra root e worktree. L'opzione
`--reserve`, prima di `--`, consente al massimo una sessione gestita di
riserva, che occupa uno dei due slot. Il daemon Claude gestisce separatamente
il proprio pool. `claude --bg` è asincrono e va avviato fuori da questo runner.
Il runner richiede `python3` su macOS o Linux. Restituisce 75 quando il lease
è occupato, 2 per sintassi CLI errata e 1 per errori del runner. Dopo l'avvio
propaga il codice del programma, o 128 più il numero del segnale se termina
per segnale.
Per ridurre i pack del clone parziale del sito usa `bin/git-partial-compact`; misure, conversione del clone completo e limiti sono nel reference operativo.

Corpus/API:

```bash
cd frontaliere-articles
npx -y tsx@4 scripts/build-api.mjs
```

Usa `tsx`, non `node`: i sorgenti hanno specificatori ESM relativi senza
estensione. Per il sito usa gli script di
`frontaliere-si-o-no/package.json` (`test`, `build:fast`, ecc.).

Il sito e' grande: non crearne un secondo clone e non materializzare `public/`
e `data/` in ogni worktree. Crea worktree sparse con:

```bash
frontaliere-si-o-no/scripts/dev/fast-worktree.sh <nome> [--add <path>]
```

L'helper è indipendente dal provider: dopo averlo eseguito, apri Codex,
Claude, Gemini, Grok, Copilot o Antigravity nel percorso stampato. Per il
corpus usa il suo helper sparse `frontaliere-articles/scripts/dev/fast-worktree.sh`;
per il piccolo repo Reddit basta un linked worktree da `origin/main`.

I worktree condividono il `node_modules` principale: non eseguire `npm install`
al loro interno. L'assenza di `public/` o `data/` in un worktree sparse non
prova che il file non esista nel repository; usa `git show`, `git ls-tree` o
materializza soltanto il path necessario con `git sparse-checkout add <path>`.
Non disattivare lo sparse sul sito: `git sparse-checkout disable`,
`git config [--worktree] core.sparseCheckout false` e
`git -c core.sparseCheckout=false ...` su `frontaliere-si-o-no` o su un suo
worktree sono bloccati da `bin/agent-resource-guard.mjs` (materializzano circa
5,5 GiB di `public/` e `data/`; il 2026-11-15 quattro worktree cosi' hanno
riempito il disco). Il corpus e il repo Reddit non sono toccati dal blocco.

Per verificare una patch contro un base senza toccare checkout, indice o file
stranieri usa l'indice privato di `bin/verify-patch-index.mjs`:

```bash
node bin/verify-patch-index.mjs \
  --repo /percorso/al/repo \
  --base origin/main \
  --patch /tmp/modifica.patch \
  --expected /tmp/hashes.json
```

`hashes.json` è un oggetto semplice `{"path/relativo":"<SHA-256 esadecimale>"}`;
può includere anche path invariati. L'output JSON contiene `actualBase`, il
`tree` risultante dall'indice temporaneo, `changedPaths` con stato e modalità,
gli SHA-256 in `hashes` (`null` per i delete) e gli scostamenti in
`expectedMismatch`. Il comando risolve il commit, esegue
`git read-tree`, `git apply --cached --check` e `git apply --cached`, poi legge
`git show :path` in streaming: non fa checkout e non materializza `public/` o
`data/`.

Per questo roundtrip di verifica è vietato usare `git archive` dell'intero
repository o ricostruire un clone: oltre a essere inutile, può consumare
spazio con repository grandi. Il divieto è circoscritto alla verifica delle
patch e non cambia le procedure di build esistenti che usano legittimamente
archivi completi.

## Git, PR e merge

- `gh` e' autenticato come `valerielinc-ops`. Per il corpus specifica sempre
  `--repo consolatoliechtenstein-art/frontaliere-articles` quando il comando non viene
  eseguito sicuramente dal suo checkout.
- Il sito ha admin; il corpus ha write ma non admin. Gli shard non vanno
  modificati a mano. Se eccezionalmente serve l'identita' del proprietario,
  usa `bin/gh-consolato` (il token e' nel coordinatore dell'owner, nessun caricamento di
  Remote Config nella sessione).
- Su entrambi i repo: test verdi -> review automatica -> auto-merge dopo
  `## LGTM`. Non mergiare a mano una PR che il ciclo sta seguendo.
- Repo root `valerielinc-ops/frontaliere-workspace`: nessuna review
  automatica; un ruleset su `main` rende obbligatorio il check `sanity`
  (`PR sanity`). Dopo `gh pr create` attiva `gh pr merge <N> --repo
  valerielinc-ops/frontaliere-workspace --auto --squash` e attendi `merged`
  con la subscription; GitHub mergia solo a check verde.
- **Completion gate per le implementazioni:** salvo richiesta esplicita di sola
  diagnosi, draft o codice non pubblicato, un'implementazione non è conclusa
  quando il codice è soltanto pronto o la PR è soltanto aperta. Lo stesso ciclo
  deve eseguire commit, push, apertura della PR verso `main`, attivazione del
  percorso di review/auto-merge, attesa dello stato `MERGED`, verifica del
  risultato e cleanup del worktree/branch locale. Se un blocco esterno
  impedisce il merge, va dichiarato come blocco operativo e il task resta aperto.
- Il body delle PR deve contenere esattamente `## Implementato` e
  `## Non implementato (ancora)`. Inserisci bullet sostanziosi prima di
  qualsiasi sottosezione.
- Ogni bullet di `Non implementato (ancora)` deve dire
  `in questa PR`, `PR concatenata #N`, `blocked: <causa>` oppure esplicitare
  `per scelta`/`by construction`; `fuori scope` da solo non basta.

Prima di diagnosticare permessi, push insoliti o gate PR, leggi la sezione
`Pushare e aprire PR` del riferimento.

## Sincronizzazione del ciclo agentico

`frontaliere-articles/scripts/ci/loop-sync-manifest.json` decide dove correggere
un file condiviso:

| `mode` | Dove correggere |
|---|---|
| `identical` | Nel sito, poi lascia che la modifica scenda. |
| `adapted` | Nel corpus. |
| `corpus-only` | Nel corpus. |
| assente | Nessun vincolo di mirror. |

Non correggere direttamente nel corpus un file `identical`: crea
`corpus-ahead`. Quando chiudi un `site-ahead`, controlla anche file, workflow e
test nominati dal codice ma non importati; il drift check confronta solo i file
elencati e non vede queste dipendenze implicite.

Prima di modificare un file condiviso, esegui
`bin/where-to-fix <percorso>` per verificare il repo corretto.

## Residui e snapshot

Prima di recuperare un branch o worktree apparentemente orfano, confronta il
diff con la base e la lista file della PR. Se non esistono file `status: added`,
ispeziona le poche aggiunte residue prima di concludere che contengano lavoro
nuovo. Uno snapshot va in un tag `snapshot/<nome>`, mai in una PR draft usata
come archivio. La procedura completa e il caso storico sono nella sezione
`Lo stato orfano di una sessione morta` del riferimento.

Per reaper dei processi residui, misure del disco e i relativi LaunchAgent,
consulta `Processi orfani e sentinella del disco` nel riferimento operativo.

## Hook della root

Gli hook devono restare attivi dalla root in `.claude/settings.json` e in
`.codex/hooks.json`; puntano agli script del sito per gate PR, pulizia worktree (sito, poi corpus),
registrazione e attesa delle PR. Un blocco del gate e' feedback da correggere,
non un errore da aggirare.

La guardia GitHub risale dalla directory corrente alla root: si applica anche
dai checkout figli e dai worktree. Fuori dal workspace, se non trova lo script,
resta fail-open per non bloccare sessioni legittime.

Gli hook Bash Pre/PostToolUse non sono piu' elencati nelle due configurazioni:
entrambe chiamano `bin/hook-dispatch.mjs`, che li esegue in worker thread di un
solo processo node. Per aggiungere, togliere o spostare un hook Bash modifica il
suo `MANIFEST` e i test di parita' in `tests/hook-dispatch.test.mjs`; per gli
altri eventi aggiorna entrambe le configurazioni della root. Per il contratto
completo leggi la sezione `Hook: sollevati nella root` del riferimento.

Per vedere cosa occupa la context window usa `unclog` (installato con `uv tool
install unclog`): elenca agenti, skill, comandi e server MCP col loro costo in
token e segnala gli MCP non invocati da 30 giorni. E' di sola lettura e non
fa rete; la rimozione e' un passo interattivo separato.

## Invarianti delle deleghe

- `bin/git-safety-policy.mjs` blocca i bypass degli hook (`core.hooksPath`,
  `--no-verify`, `commit -n`, `HUSKY=0`) e `git stash` non etichettato: la pila
  e' condivisa tra worktree. Niente aggiramenti: correggi la causa dell'hook.
- Una scrittura negata a un subagente non la esegue chi lo coordina al suo posto.
- Ogni agente scrive e cancella solo nella propria sottocartella, mai con glob
  in cartelle condivise.
- `~/.claude/settings.json` solo su richiesta: leggilo subito prima di scrivere,
  mai con comandi ritardati, fermati se il valore non e' quello atteso.
- «Rosso preesistente» solo con l'elenco dei nomi confrontato con una base
  pulita e coi file materializzati; «listener attivo» solo dopo averlo verificato.
- Una subscription su PR comprende sempre `failed`; «in attesa di review» solo dopo
  aver letto una volta i check: con la CI rossa la review non parte.
- Limiti e bypass scritti nel report di un agente vanno riportati nel body della
  PR e all'utente.

## Estendere il workspace

Per aggiungere un repo usa la skill `add-repo-workspace` disponibile in
`.agents/skills/add-repo-workspace/` per Codex e in
`.claude/skills/add-repo-workspace/` per Claude Code.
