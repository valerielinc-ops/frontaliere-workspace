# Workspace frontaliereticino.ch

Qui ci sono solo fatti e regole che non si ricavano dal codice, ciascuno con il
suo perché. Procedure, misure e cronologia stanno in
`.agents/references/workspace-operational-details.md` (qui sotto: il
riferimento): leggi solo la sezione citata quando ti serve.

Quello che non va mai fatto è imposto anche da strumenti: deny rule in
`.claude/settings.json`, hook in `bin/` e nel sito, check in CI. Un blocco
spiega il proprio motivo: correggi la causa invece di cercare un comando
equivalente che lo aggiri.

## Avvio e confini

- Apri Codex, Claude Code, Gemini, Grok, Copilot o Antigravity da
  `~/Projects/frontaliere`: hook, guardie e path di questo file partono da qui,
  e da un repo figlio o da `~/Projects` non si caricano.
- Per una diagnosi in sola lettura usa i checkout esistenti. Per modificare un
  repo crea o riusa un worktree basato sul suo `origin/main` aggiornato e avvia
  l'agente lì dentro: il checkout principale è condiviso con altri agenti ed è
  spesso sporco o indietro. Non usare il worktree nativo del provider quando
  materializza un checkout completo del sito o del corpus (vedi «Comandi e
  worktree»).
- I repo figli sono indipendenti: `.git`, branch e PR propri, esclusi dal git
  della root. Prima di lavorarci leggi le loro istruzioni locali.
- Lavorare su più repo è normale, ma il loro confine è HTTP: niente import
  diretti tra sito e corpus, perché si pubblicano e si versionano separatamente.

## Repository

| Cartella | Origin | Ruolo |
|---|---|---|
| `frontaliere-si-o-no/` | `valerielinc-ops/frontaliere-si-o-no` | Sito, SPA e sorgente del package articoli/engine. |
| `frontaliere-articles/` | `consolatoliechtenstein-art/frontaliere-articles` | Mirror pubblicatore del corpus e dell'API dati. |
| `frontaliere-operator/` | `valerielinc-ops/frontaliere-operator` | Repository operativo privato. |

- L'identità del corpus vive solo in `config/corpus-identity.json`, letta da
  `bin/corpus-identity.mjs`: se l'account cambia si modifica quel file, non gli
  strumenti. L'account `nanakokyobashi-rgb` è dismesso dal 2026-11-29 e compare
  solo in riferimenti storici. Dettagli: «Repository: identità del corpus e
  clone» nel riferimento.
- Il clone del sito sul laptop principale è completo; sul Mac host agenti è
  parziale `blob:none`. Prima di applicare ricette da clone shallow
  (`--no-thin --force`) verifica `git rev-parse --is-shallow-repository` e
  `git config remote.origin.partialclonefilter`: su un clone parziale fanno
  danni.
- Non clonare i circa 100 repo shard `frontaliere-<cantone>-<locale>` o
  `frontaliere-articoli*-<locale>`: sono target di deploy generati da 20-26 GB.
  Per ispezionarli usa GitHub API o la superficie pubblicata.

## Confine sito-corpus

- Il sito consuma JSON pubblicato via HTTP: non importa
  `frontaliere-articles/content/**` a build time.
- Il codice condiviso nasce in `frontaliere-si-o-no/packages/articles`: le
  modifiche all'engine si fanno lì e poi scendono nel repo pubblicatore.
- Il corpus pubblica `dist/api/` su GitHub Pages/R2 e notifica il sito. I
  workflow dei due repo possono divergere: prima di modificare mirror o deploy
  leggi «Stato del mirror» nel riferimento.
- `SiteShellContract` attraversa il confine senza un import verificabile: se
  cambia il contratto, aggiorna e verifica nello stesso giro anche la metà
  `host/` del repo pubblicatore.
- Per conoscere lo stato del corpus leggi per primo `dist/api/manifest.json`:
  `commit` lo identifica e `counts` rivela un set troncato.

## Credenziali e produzione

- I secret vivono in Firebase Remote Config, progetto `frontaliere-ticino`. Non
  copiarli in file del repository né nell'output della sessione: il repo root è
  pubblico e i transcript restano. Le deny rule bloccano la lettura diretta di
  chiavi e token.
- Il service account in `~/.config/frontaliere/sa-frontaliere-ticino.json` ha
  poteri da owner di produzione: prima di un comando `gcloud`/`firebase` che
  cancella o sovrascrive, risolvi esattamente target ed effetto.
- Per avere le variabili usa `source bin/rc-env.sh` dalla root; se fallisce, la
  riga `✖` dice la causa. Un parametro nuovo va aggiunto alla mappa `RC_TO_ENV`
  di `frontaliere-articles/generator/scripts/load-rc-env.mjs`, altrimenti il
  loader non lo esporta.
- Il PAT `GITHUB_PAT_NANAKO` è morto (403 suspended): non usarlo. Il PAT
  dell'owner del corpus lo legge solo il coordinatore launchd di quell'identità.
  Dopo la rotazione di un token forza il refresh della cache del coordinatore
  con `FRONTALIERE_GH_RC_REFRESH=1`.
- Loader, PAT del corpus e cache nel portachiavi: «Credenziali: loader, PAT del
  corpus e cache del coordinatore» nel riferimento. Ruoli, autenticazione e
  recupero della chiave: «Credenziali».

## Candidature automatizzate

Quando un blocco impedisce una candidatura automatizzata, correggi la causa
condivisa per tutti gli utenti e i portali interessati, senza eccezioni per ID
o interventi validi solo sul caso osservato. Verifica il contratto sulla fonte
nativa e conserva `unknown` quando la conferma d'invio non è dimostrata: non
dichiarare invii senza prova. Ogni recovery deve avere tentativi limitati e
backoff coerente con la causa, essere idempotente
e impedire invii duplicati, rispettando approvazioni e fatti richiesti al
candidato. La fix è completa dopo merge, pubblicazione dei componenti coinvolti
e prova reale del caso originario compatibile con lo stato corrente, senza
reinviare candidature già inviate o dall'esito incerto. Un blocco esterno o una
risposta ancora necessaria restano espliciti, senza promettere autonomia totale.

## Esperimenti e feature flag

- Gli esperimenti nuovi degli agenti passano da Firebase Remote Config (flag,
  rollout, assegnazione delle varianti) e, quando serve misurare, da Firebase
  Analytics. È una scelta del proprietario: PostHog non si usa per creare
  esperimenti, assegnare varianti o decidere il comportamento del prodotto, e
  il suo codice esistente si legge solo per compatibilità o telemetria storica,
  salvo una sua richiesta esplicita.
- Ogni flag nuovo ha un default locale sicuro e una strategia esplicita di
  `fetchAndActivate` prima di essere usato in produzione, così un Remote Config
  irraggiungibile non cambia il comportamento. Niente fallback sperimentali a
  PostHog.

## Gate PII locale

- La blocklist PII è un file non tracciato, per clone, in
  `info/pii-blocklist.txt` sotto la directory Git comune. Risolvi il path con
  `git rev-parse --git-path info/pii-blocklist.txt`: nei linked worktree `.git`
  è un file e il percorso letterale `.git/info/...` non esiste.
- Se il file manca, il gate collega il fallback centrale (lo stesso file, non
  tracciato, nella directory Git comune della root del workspace) senza
  copiarlo nel worktree. Se manca anche quello, se è fuori dal workspace o se
  non è un file valido, il gate si ferma e chiede al proprietario. La blocklist
  non si committa.

## Deleghe Codex per il backlog

- Il fixer riceve una scheda ratificata: issue e repo, causa ed evidenza, file o
  confini autorizzati, risultato atteso e verifica misurabile. Per una causa
  ancora ignota fai prima una diagnosi circoscritta e ratifica la scheda. Se il
  fixer trova una causa nuova, estende lo scope oppure resta in attesa di un
  evento, e in entrambi i casi fa checkpoint al padre con evidenza e prossima
  azione. Test, review e percorso di merge restano.
- Usa il profilo specifico di `.codex/agents/` invece di un worker generico,
  perché fissa modello ed effort in base a capacità e costo: `bl-scout` e
  `bl-verifier` per inventario e rimisura, `bl-fixer-lite` per fix meccaniche
  con causa nota fino a tre file, `bl-planner` per diagnosi e scheda,
  `bl-fixer` per invarianti, dati di produzione e cambi coordinati.
- Se la diagnosi resta inconcludente dopo una verifica concreta, riporta
  evidenza e dubbio al padre, che decide se serve un profilo superiore.
- Attese, riconciliazione e follow-up dei subagenti: «Deleghe Codex: profili e
  attese» nel riferimento.

## Coordinatore GitHub locale

- Ogni chiamata GitHub degli agenti passa dal coordinatore condiviso, cioè da
  `gh` (lo shim `~/.local/bin/gh`) o da `bin/gh-frontaliere`: coda, quota,
  deduplica e backoff sono comuni a tutti gli agenti, e un canale esterno (REST
  o GraphQL diretto, `curl`, SDK, browser o UI di GitHub) li aggira. Con un
  timeout o una quota esaurita controlla `bin/gh-frontaliere status` e ritenta
  dallo stesso canale.
- Per attendere PR, workflow o deploy usa
  `bin/gh-frontaliere events subscribe ...` e un solo
  `bin/gh-frontaliere events listen <id>`, poi fai altro lavoro: il polling
  (`gh pr view`, `gh run view`, `gh pr checks`, `--watch`) consuma la quota
  condivisa. Una subscription su PR include sempre `failed`. Alla scadenza il
  goal diventa `timed-out` con la prossima azione esplicita.
- `gh api` senza `-X` diventa POST appena ci sono parametri (`-f`/`-F`): una
  lettura con parametri vuole `-X GET`.
- Il coordinatore rifiuta tre cose, ciascuna con un override riservato al
  proprietario che non va mai in uno script agentico o in un workflow:
  - `gh workflow run` su `deploy.yml` e `deploy-publish.yml`: si rilanciano dal
    loro ciclo e una seconda run finirebbe in coda;
  - `gh pr update-branch` e gli equivalenti API: il merge web-flow cambia la
    HEAD, cancella le run e invalida le review. Con un conflitto reale usa
    `git merge-tree` e un merge locale;
  - la cancellazione di run Actions: la prima richiesta produce un
    `request_id`, poi ti fermi e chiedi al proprietario, che conferma da un
    terminale interattivo. Non eseguire tu il comando di conferma.
- La daily-brief è bloccata dal proprietario dal 2026-10-25: non riattivare
  `send-daily-brief.yml` né cambiare `ENABLE_DAILY_BRIEF` o il file di blocco
  senza una sua istruzione esplicita nella conversazione.
- launchd esegue una release congelata del coordinatore, non `bin/`: dopo il
  merge di una modifica agli script serve
  `bin/github-coordinator-release deploy`. Non avviare copie del coordinatore
  fuori da launchd. Diagnosi locale senza auto-avvio:
  `bin/gh-frontaliere health --alert-only`.
- `bin/gh-consolato` usa la coda dell'identità owner del corpus, che condivide
  la quota con la CI del corpus: non usarla per distribuire il carico.
- Subscription, observer condivisi, gc, webhook, tunnel, corsie e launchd:
  «Coordinatore GitHub locale» nel riferimento.

## Comandi e worktree

- Test della root: `node bin/workspace-check.mjs` esegue i controlli sui file
  cambiati rispetto a `origin/main` e i test della suite legati a quei file;
  con `--all` esegue l'intera suite, la stessa della CI `PR sanity`. In un
  linked worktree della root lo stesso controllo gira da solo come Stop hook.
  Una modifica alla root è pronta per la PR quando `workspace-check` è verde e
  hai seguito la skill `verify`, con gli esiti nel body della PR.
- Corpus/API: `cd frontaliere-articles && npx -y tsx@4 scripts/build-api.mjs`.
  Usa `tsx`, non `node`: i sorgenti hanno specificatori ESM relativi senza
  estensione.
- Sito: gli script di `frontaliere-si-o-no/package.json` (`test`,
  `build:fast`, ...).
- Il sito è grande: non crearne un secondo clone. Crea i worktree sparse con
  `frontaliere-si-o-no/scripts/dev/fast-worktree.sh <nome> [--add <path>]` (il
  corpus ha il suo helper omonimo) e apri l'agente nel percorso stampato.
- Non disattivare lo sparse sul sito: materializza circa 5,5 GiB di `public/` e
  `data/`, e il 2026-11-15 quattro worktree così hanno riempito il disco. La
  guardia delle risorse lo blocca.
- I worktree condividono il `node_modules` principale: non eseguire
  `npm install` al loro interno.
- In un worktree sparse l'assenza di `public/` o `data/` non prova che un file
  non esista: usa `git show`, `git ls-tree` o materializza solo quel path con
  `git sparse-checkout add <path>`.
- I lanci LLM non interattivi passano da
  `node ~/Projects/frontaliere/bin/agent-resource-guard.mjs --run-llm -- <comando>`:
  gli slot sono due per macchina, condivisi tra root e worktree, ed esito 75
  significa occupato.
- Per verificare una patch contro un base senza toccare checkout o indice usa
  `bin/verify-patch-index.mjs`. Per quel controllo non usare `git archive`
  dell'intero repository né un clone ricostruito: consumano spazio inutilmente.
- Guardia risorse, `--reserve`, `verify-patch-index` e `git-partial-compact`:
  «Comandi e worktree: guardia risorse, sparse e verifica delle patch» nel
  riferimento.

## Git, PR e merge

- `gh` è autenticato come `valerielinc-ops`. Per il corpus specifica sempre
  `--repo consolatoliechtenstein-art/frontaliere-articles` quando non sei
  sicuramente nel suo checkout.
- Il sito ha admin, il corpus solo write. Gli shard non si modificano a mano.
  Se eccezionalmente serve l'identità del proprietario del corpus, usa
  `bin/gh-consolato`: il token sta nel coordinatore dell'owner e la sessione non
  carica Remote Config.
- Sito e corpus: test verdi, review automatica, auto-merge dopo `## LGTM`. Non
  mergiare a mano una PR che il ciclo sta seguendo.
- Root (`valerielinc-ops/frontaliere-workspace`): nessuna review automatica.
  Dopo `gh pr create` attiva
  `gh pr merge <N> --repo valerielinc-ops/frontaliere-workspace --auto --squash`:
  GitHub mergia quando il check obbligatorio `sanity` è verde.
- Un'implementazione è conclusa solo dopo commit, push, PR verso `main`,
  auto-merge attivo, stato `MERGED` atteso con la subscription, verifica del
  risultato e pulizia di worktree e branch locale. Fa eccezione solo una
  richiesta esplicita di sola diagnosi, draft o codice non pubblicato. Se un
  blocco esterno impedisce il merge, dichiaralo come blocco operativo: il task
  resta aperto.
- Il body delle PR contiene esattamente `## Implementato` e
  `## Non implementato (ancora)`, con bullet sostanziosi prima di qualsiasi
  sottosezione. Ogni bullet di `Non implementato (ancora)` dice
  `in questa PR`, `PR concatenata #N`, `blocked: <causa>` oppure
  `per scelta`/`by construction`: «fuori scope» da solo non basta.
- Permessi, push insoliti o gate PR: «Pushare e aprire PR» nel riferimento.

## Sincronizzazione del ciclo agentico

- `frontaliere-articles/scripts/ci/loop-sync-manifest.json` decide dove
  correggere un file condiviso; prima di modificarlo esegui
  `bin/where-to-fix <percorso>`. Con `identical` correggi nel sito e lascia che
  la modifica scenda: correggere nel corpus crea `corpus-ahead`. Con `adapted` e
  `corpus-only` correggi nel corpus; senza voce non c'è vincolo di mirror.
- Quando chiudi un `site-ahead`, controlla anche file, workflow e test nominati
  dal codice ma non importati: il drift check confronta solo i file elencati.

## Residui e snapshot

- Prima di recuperare un branch o worktree apparentemente orfano, confronta il
  diff con la base e la lista file della PR; se non ci sono file
  `status: added`, ispeziona le poche aggiunte residue prima di concludere che
  contengano lavoro nuovo. Uno snapshot va in un tag `snapshot/<nome>`, mai in
  una PR draft usata come archivio. Procedura: «Lo stato orfano di una sessione
  morta» nel riferimento; processi residui e disco: «Processi orfani e
  sentinella del disco».

## Hook, guardie e deny rule

- Gli hook restano attivi dalla root in `.claude/settings.json` e in
  `.codex/hooks.json` e si caricano all'avvio: dopo una modifica le sessioni già
  aperte vanno riavviate. Gli hook Bash passano da `bin/hook-dispatch.mjs`: per
  aggiungerne, toglierne o spostarne uno modifica il suo `MANIFEST` e i test di
  parità in `tests/hook-dispatch.test.mjs`; per gli altri eventi aggiorna
  entrambe le configurazioni. Contratto: «Hook: sollevati nella root» e «Hook
  della root: guardia GitHub, dispatcher e unclog» nel riferimento.
- `bin/git-safety-policy.mjs` blocca i bypass degli hook git (`core.hooksPath`,
  `--no-verify`, `commit -n`, `HUSKY=0`) e `git stash` non etichettato, perché
  la pila di stash è condivisa tra worktree.
- Le deny rule di `.claude/settings.json` coprono ciò che non si può annullare:
  lettura di chiavi e token, comandi git che buttano lavoro non committato
  (`reset --hard`, `checkout --`, `restore`, `clean`,
  `worktree remove --force`), force push (`--force-with-lease` resta libero),
  merge con `--admin`, cancellazione di dati di produzione. Per togliere un file
  dall'indice usa `git reset -q -- <path>`. Se un comando bloccato serve
  davvero, chiedi al proprietario di eseguirlo lui. Elenco e motivi: «Deny rule
  e controllo di fine turno» nel riferimento.

## Invarianti delle deleghe

- Una scrittura negata a un subagente non la esegue chi lo coordina al suo
  posto.
- Ogni agente scrive e cancella solo nella propria sottocartella, mai con glob
  in cartelle condivise.
- `~/.claude/settings.json` si modifica solo su richiesta: leggilo subito prima
  di scrivere, mai con comandi ritardati, e fermati se il valore non è quello
  atteso.
- «Rosso preesistente» solo con l'elenco dei nomi confrontato con una base
  pulita e coi file materializzati; «listener attivo» solo dopo averlo
  verificato; «in attesa di review» solo dopo aver letto una volta i check,
  perché con la CI rossa la review non parte.
- Limiti e bypass scritti nel report di un agente vanno riportati nel body
  della PR e all'utente.

## Estendere il workspace

- Per aggiungere un repo usa la skill `add-repo-workspace`
  (`.agents/skills/add-repo-workspace/` per Codex,
  `.claude/skills/add-repo-workspace/` per Claude Code).
