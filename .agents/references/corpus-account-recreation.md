# Ricreare l'account del corpus su un owner nuovo

Runbook per il caso in cui l'account GitHub che ospita il corpus venga
sospeso o cancellato (successo il 2026-11-29 a `nanakokyobashi-rgb`: la
migrazione su `consolatoliechtenstein-art` perse 933 commit di storia perche'
non c'era un mirror completo, e richiese giorni). Con il kit la ricreazione e'
una procedura di ore, di cui la parte lunga e' un `git push`.

Il kit sono due comandi e un mirror giornaliero:

| Pezzo | Cosa fa |
|---|---|
| `bin/corpus-account-backup` | mirror bare completo di 11 repo (corpus, 8 shard, 2 di supporto) + esportazione giornaliera delle impostazioni (launch agent alle 04:10) |
| `bin/corpus-account-bootstrap` | dal mirror e dall'esportazione ricrea i repo su un owner nuovo; dry-run di default, idempotente |
| questo file | ordine, tempi, chi fa cosa, verifica |

L'identita' del corpus vive in un punto solo per repo
(`config/corpus-identity.json` della root, `frontaliere-si-o-no/scripts/lib/corpus-identity.json`
del sito, `scripts/lib/corpus-repository.mjs` del corpus): ricreare l'account
vuol dire cambiare quei file e rilanciare, non cercare l'owner nel codice.

## 0. Prima che serva: il backup

```bash
bin/corpus-account-backup install        # una volta per Mac: scrive e carica il launch agent
bin/corpus-account-backup status         # launch agent, ultimo giro, dimensioni
bin/corpus-account-backup run --dry-run  # il piano senza toccare nulla
```

* Dove: `~/.local/share/frontaliere/corpus-account-mirror/<repo>.git`
  (`git clone --mirror`, poi `git remote update --prune`) e
  `.../settings/<YYYYMMDD>/<repo>.json`; si conservano le ultime 14
  esportazioni. Ogni giro scrive anche `_summary.json` (durata, branch, tag,
  byte per repo).
* Repo coperti (11): `frontaliere-articles`, gli 8 shard
  `frontaliere-articolifrontaliere-{it,en,de,fr}` e
  `frontaliere-articolisvizzera-{it,en,de,fr}`,
  `frontaliere-actions-parity`, `frontaliere-editorial-pages-staging`. Gli
  shard uri/vaud/vallese stanno su `valerielinc-ops` e non sono coperti.
* Il mirror include anche `refs/pull/*` (e' una copia completa); e' il
  bootstrap a escluderli dal push.
* Esportazione: default branch, descrizione/topic/visibilita', metodi di
  merge, `allow_auto_merge`/`delete_branch_on_merge`, Pages, permessi Actions
  e dei workflow, policy Actions (`actions.policies`, API `2026-03-10`:
  conditions e rules), elenco dei workflow registrati con il loro stato
  (`workflows`), variabili (nome e valore), NOMI dei secret, label, webhook
  (mai il secret), ruleset, collaboratori, chiavi di deploy (parte pubblica).
  Nessun valore di secret viene mai letto. Il repo Devvit non fa piu' parte del
  kit (cancellato il 2026-12-05 per decisione del proprietario); il suo mirror
  nella cartella e' un residuo storico e il bootstrap lo ignora.
* Quota: 3 letture con l'identita' `default` e 8 con
  `bin/gh-frontaliere --identity <owner>` per repo, cioe' meno di 100 chiamate
  al giorno. La quota dell'owner e' quella della CI del corpus.
* Misure del primo giro (2026-12-05, Mac principale): vedi il rapporto
  `piano/impl/K1.md` della migrazione (15 minuti, 1,4 GiB; il clone di
  `frontaliere-articles` da solo e' circa 12 minuti, 458 branch, 401 tag).
  Un aggiornamento incrementale dura pochi secondi.
* Codici d'uscita: 0 ok, 1 almeno un repo o una sezione falliti, 2 sintassi,
  3 prerequisiti (git, identita', mirror root), 4 nessun repo leggibile
  (account sospeso o cancellato: i mirror presenti restano intatti, e il
  giro non cancella le esportazioni vecchie), 75 giro gia' in corso.
* Se il backup esce con 4 per due giorni di fila e' il segnale che l'account
  e' perso: passare alla sezione 1. Controllare con `bin/corpus-account-backup status`
  e con `~/Library/Logs/frontaliere/corpus-account-backup.log`.
* Sul Mac host agenti si installa allo stesso modo; basta un Mac solo per
  avere il mirror, due danno ridondanza.

## 1. Ricreazione, in ordine

Tempi stimati per un account di dimensioni attuali (1,4 GiB, 458 branch).

| # | Chi | Cosa | Tempo |
|---|---|---|---|
| 1 | proprietario | Creare l'account GitHub nuovo (piano free va bene; verificare la mail) e il PAT **classico senza scadenza** con scope `repo`, `workflow`, `admin:repo_hook`, `delete_repo` | 10 min |
| 2 | proprietario | Salvare il PAT in Remote Config, namespace `firebase-server`, chiave `GITHUB_PAT_<OWNER MAIUSCOLO, - → _>` (es. `GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART`). Mai in un file, mai in chat | 5 min |
| 3 | agente | `bin/corpus-account-bootstrap --owner <nuovo>`: leggere il piano (dry-run), controllare mirror ed esportazione | 5 min |
| 4 | agente (owner del terminale) | `bin/corpus-account-bootstrap --owner <nuovo> --apply` (vedi sotto) | 20-60 min, quasi tutto il push |
| 5 | proprietario | GitHub App `frontaliere-automation`: installazione, permessi accettati, secret `APP_ID`/`APP_PRIVATE_KEY` solo con `--body-file`, conio verificato nel log, poi `rm -P` della `.pem` (sezione 4a) | 15 min |
| 6 | proprietario | Provider WIF GCP: aggiornare la condizione (comandi stampati dal bootstrap, sezione 2) | 10 min |
| 7 | agente | PR di codice dalla checklist (sezione 3), in parallelo tra loro | 2-4 h con review |
| 8 | proprietario/agente | `CODEX_AUTH_JSON` (4b), deploy key degli shard (4c), webhook (4d), secret scanning (4e) | 30 min |
| 9 | agente | Verifica (sezione 5), poi `--apply --enable-actions`: policy, registrazione dei workflow, daily brief spento (sezione 1b) | 30 min |

### Il bootstrap

```bash
# 1. piano: nessuna rete, nessuna scrittura; esce 3 se manca un mirror
bin/corpus-account-bootstrap --owner nuovo-owner

# 2. esecuzione (dal terminale del proprietario o di una sessione autorizzata)
source bin/rc-env.sh                       # fornisce FRONTALIERE_GH_WEBHOOK_SECRET
bin/corpus-account-bootstrap --owner nuovo-owner --apply
```

* Con `--apply` legge il PAT da Remote Config (`--pat-key` per un'altra
  chiave; `CORPUS_ACCOUNT_PAT` nell'ambiente lo sostituisce se Remote Config
  non e' raggiungibile). Il PAT resta in memoria: arriva al `gh` reale come
  `GH_TOKEN` e a git come header via variabili d'ambiente, ed e' rimosso da
  ogni riga di output. Il comando usa il `gh` **reale**, non lo shim del
  coordinatore: il nuovo account non ha ancora un coordinatore. Per questo si
  esegue da un terminale del proprietario, non da un agente con la guardia
  `github-api-policy` attiva.
* Rifiuta `--apply` sull'owner gia' in uso (leggendo
  `config/corpus-identity.json`): imposterebbe default branch e Actions di
  repo vivi. `--allow-existing-owner` solo per un ripristino deliberato.
* Per ogni repo, in ordine: crea (stessa visibilita'), spegne Actions se l'ha
  creato, `git push` di branch e tag dal mirror a lotti da 100 ref (prima
  `main`, mai `--force`, mai `refs/pull/*`), imposta default branch `main` e le
  impostazioni, Pages come nell'esportazione, variabili, label, webhook,
  ruleset, invito a `valerielinc-ops` (write su corpus e repo di
  supporto; read sugli shard) con accettazione dall'identita' default,
  chiavi di deploy sugli shard, elenco dei secret mancanti con la loro
  sorgente.
* Idempotente: ogni passo legge lo stato e agisce solo se differisce; un
  secondo giro non fa nessuna POST/PUT/PATCH (provato nei test). Un push
  interrotto riprende dai ref mancanti. Su un account personale GitHub puo'
  ignorare il livello `read` dell'invito (i collaboratori hanno write).
* Il webhook del corpus punta al coordinatore `default`
  (`https://gh-default.frontaliereticino.ch/github/webhook`, piu' gli URL
  esportati) con gli eventi dell'esportazione piu' `push`, `issues`,
  `check_run`, `check_suite`, `status`; il secret e'
  `FRONTALIERE_GH_WEBHOOK_SECRET` dall'ambiente, e senza quella variabile il
  passo si salta dichiarandolo.
* **Actions resta spento** sui repo creati (`--enable-actions` lo accende, un
  passo alla fine): i cron del corpus partirebbero prima di PAT, App e
  secret, con la raffica di rossi e di issue che la registrazione a scaglioni
  del 2026 voleva evitare.
* Il ramo predefinito e' `main` subito dopo il push (passo `impostazioni`),
  sempre prima di accendere Actions: i workflow si registrano leggendo il
  ramo predefinito, e con un ramo diverso (nel 2026 era
  `codex-consolato-canton-editorial-registration`) ne restavano 7 non
  registrati. Il valore esportato del ramo predefinito NON viene riusato.
* Policy Actions: passo `policy-actions`, chi lo esegue e' il bootstrap. Dal
  2026-12-02 GitHub blocca `pull_request_target` nei repo pubblici senza
  policy, quindi `enable-native-automerge.yml` e
  `retry-code-check-after-body-edit.yml` non partirebbero. Il bootstrap
  ricrea le policy dell'esportazione (`actions.policies`) e, se manca, per il
  corpus la policy di ripiego `allow-pull_request_target-automerge-retry`
  (enforcement `active`, `conditions.workflow_path.include` = i due file,
  regola `restrict_action_events` con `pull_request_target`,
  `pull_request_review`, `workflow_run`, `workflow_call`; id 24008 sul corpus
  del 2026-12-05). E' una `POST repos/<owner>/<repo>/actions/policies` con
  `X-GitHub-Api-Version: 2026-03-10`, idempotente per nome; il body va sempre
  in un file (`--input /percorso/assoluto/policy.json`, il client del bootstrap
  usa un file 0600 temporaneo), mai `--input -`: il coordinatore non inoltra lo
  stdin e GitHub risponde 422 «data cannot be null». Prova a mano:
  `gh api -X POST repos/<owner>/<repo>/actions/policies -H 'X-GitHub-Api-Version: 2026-03-10' --input /tmp/policy.json`.
  Verifica: `gh api -X GET repos/<owner>/<repo>/actions/policies -H 'X-GitHub-Api-Version: 2026-03-10'`
  elenca il nome, `enforcement: active`.
  **La policy e' una allowlist per i path che nomina**: un evento non elencato
  smette di partire. Non copre un workflow PRT nuovo o rinominato (parte in
  `startup_failure` senza job, annotation «Event 'pull_request_target' is not
  allowed to trigger Actions workflows», leggibile solo nella UI) e non segue un
  trigger aggiunto a un workflow gia' coperto. Per questo il passo
  `verifica-workflow` legge `.github/workflows` di `main` del mirror (nessuna
  rete, anche nel dry-run) e FALLISCE nominando: i workflow con
  `pull_request_target` fuori da ogni policy, gli eventi dichiarati ma non
  consentiti, `translate-pending.yml` assente. Rimedio: aggiungere path o evento
  a `PULL_REQUEST_TARGET_POLICY` in `bin/corpus-account-lib.mjs` (o alla policy
  esportata) e rilanciare. Il sito ha una policy sua (id 24007 al 2026-12-05:
  `pr-collision-detector`, `cleanup-pr-caches`, `retry-code-check-after-body-edit`;
  eventi PRT, schedule, workflow_dispatch, workflow_run) e non fa parte del kit:
  se si ricrea anche l'account del sito, la POST e' la stessa. I repo privati e
  gli shard non ne hanno bisogno; la root non ha workflow PRT.
* Secret scanning: passo `secret-scanning`, su `frontaliere-articles` e sugli 8
  shard `frontaliere-articoli{frontaliere,svizzera}-{it,de,fr,en}`. Su un
  account nuovo e' spento (era cosi' il 2026-12-05) e il workflow
  `secret-scanning-sweep` del sito resta rosso («9 non monitorabili»). Il
  bootstrap legge `security_and_analysis.secret_scanning.status` e, solo se non
  e' `enabled`, fa `PATCH repos/<owner>/<repo>` con
  `security_and_analysis[secret_scanning][status]=enabled`. NON tocca la push
  protection (`secret_scanning_push_protection`): resta spenta perche' puo'
  respingere i push degli shard, che contengono pagine generate. Dopo
  l'abilitazione la prima sweep puo' mostrare alert storici aperti; lanciala con
  `gh workflow run secret-scanning-sweep.yml --repo valerielinc-ops/frontaliere-si-o-no`.
  Se il PAT non vede `security_and_analysis` (non admin) il passo e' `skipped`
  con la causa.
* Quota: con `--apply` il bootstrap legge `rate_limit` (gratuito) subito dopo
  aver validato il PAT, stampa `remaining/limit` e il reset, e si ferma con
  codice 3 se restano meno di `--min-quota` richieste (default 500; una
  ricreazione completa ne usa circa 300, stima non misurata). Un errore «rate limit» in un passo
  porta il rimando alla stessa diagnosi; il giro riprende dove si era fermato.
* Se un push rifiuta (storia divergente, scope `workflow` mancante al PAT), il
  passo fallisce con l'errore di git e il bootstrap prosegue sugli altri repo;
  si corregge la causa e si rilancia.

### 1b. Dopo `--enable-actions` (esegue il bootstrap)

* Passo `workflow`: confronta i file di `.github/workflows` di `main` del
  mirror con `GET actions/workflows` e nomina quelli NON registrati (nel
  2026-12-05 erano 7; la diagnosi e' in `piano/impl/WR1.md` della migrazione
  quando presente). Rimedio: un nuovo push su `main` che tocca quei file li
  registra; poi rilanciare. Verifica manuale:
  `gh api -X GET 'repos/<owner>/frontaliere-articles/actions/workflows?per_page=100' --jq '.total_count'`
  uguale al numero di file in `.github/workflows` di `main` (117 il 2026-12-05;
  il numero giusto e' quello dei file, non una costante). Il passo stampa
  «N registrati, M file di main». Controlla anche che
  `gh api -X GET repos/<owner>/frontaliere-articles/actions/workflows/translate-pending.yml --jq .state`
  risponda `active`: `translate-pending.yml` e' `identical` (nasce nel sito,
  `.github/corpus-workflows/`, e scende col trasporto `sync-crawler-workflows-to-corpus`),
  il 2026-12-05 mancava e la traduzione era ferma; `verifica-workflow` e `workflow`
  lo nominano (assente da `main`, o non registrato). Ogni workflow appena
  registrato diventa schedulabile: leggi prima i cron dei sette che mancavano
  (es. `rewire-contract-watch`, `27 */6`).
* Workflow che si scaricano da soli un runtime in `runner.temp`
  (`translate-queue-recovery-watchdog`, `translate-queue-recovery`): non devono
  importare `scripts/lib/*` (il 2026-12-05 `../lib/corpus-repository.mjs` non si
  risolveva: `ERR_MODULE_NOT_FOUND`, watchdog rosso). L'osservatore e' in
  `frontaliere-articles/generator/tests/translate-queue-recovery.test.mjs` («i tre
  runtime scaricati importano solo `node:*` o fratelli scaricati»): lancialo
  dal checkout del corpus dopo il push iniziale e dopo ogni PR che tocca quei file.
  Dopo una ricreazione i workflow con guardia `github.repository == '<owner>/frontaliere-articles'`
  (15 file al 2026-12-06) saltano in silenzio finche' non cambia l'owner: il
  bootstrap li conta nel passo `verifica-workflow`. Il ri-pin dei workflow
  per id numerico (`TARGET_WORKFLOW_ID` in `translate-queue-recovery.mjs`)
  va aggiornato con l'id nuovo dopo la registrazione, altrimenti le run sono
  `wrong_workflow` (fail-closed).
* Poi spegne `generate-daily-brief.yml` (`gh workflow disable`, qui
  `PUT .../actions/workflows/generate-daily-brief.yml/disable`): il daily brief
  e' bloccato dal proprietario dal 2026-10-25. Non riattivarlo, e non cambiare
  `ENABLE_DAILY_BRIEF`. Spegne anche gli altri workflow `disabled_manually`
  dell'esportazione. Verifica: stato `disabled_manually` nell'elenco.

## 2. Provider WIF (solo proprietario)

I workflow del corpus si autenticano a GCP con la federazione
`projects/957502085858/locations/global/workloadIdentityPools/corpus-github-actions/providers/github`
verso i service account `corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com`
e `jobs-source-relay-ci@frontaliere-ticino.iam.gserviceaccount.com`. La
condizione attuale non e' leggibile con le credenziali del workspace: leggerla
prima, poi sostituire solo l'owner. Il bootstrap stampa i comandi:

```bash
gcloud iam workload-identity-pools providers describe github \
  --project=957502085858 --location=global --workload-identity-pool=corpus-github-actions \
  --format='value(attributeCondition,attributeMapping)'
gcloud iam workload-identity-pools providers update-oidc github \
  --project=957502085858 --location=global --workload-identity-pool=corpus-github-actions \
  --attribute-condition='<condizione attuale con il vecchio owner sostituito>'
# se i binding sui service account citano il repo (attribute.repository), aggiungere il nuovo:
gcloud iam service-accounts add-iam-policy-binding corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com \
  --project=frontaliere-ticino --role=roles/iam.workloadIdentityUser \
  --member='principalSet://iam.googleapis.com/projects/957502085858/locations/global/workloadIdentityPools/corpus-github-actions/attribute.repository/<nuovo>/frontaliere-articles'
```

(stesso binding per `jobs-source-relay-ci@`). Il service account
`corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com` ha i ruoli
`projects/frontaliere-ticino/roles/operatorRemoteConfigReader` e
`roles/datastore.user` (quest'ultimo concesso il 2026-12-05 per decisione del
proprietario): sono sul service account, non sull'owner GitHub, e sopravvivono
a una ricreazione; verificarli con
`gcloud projects get-iam-policy frontaliere-ticino --flatten=bindings --filter='bindings.members:corpus-actions-ci@' --format='value(bindings.role)'`.
Verifica finale della federazione: una run del corpus che legge Remote Config
senza errori di federazione WIF. Se l'attributo mappato non e'
`attribute.repository`, adattare il `--member`. Non rimuovere il vecchio owner
finche' non e' provata una run con il nuovo.

## 3. Modifiche di codice (una PR per repo, nel loro ciclo di review)

Una riga ciascuna, nell'ordine in cui il bootstrap le stampa:

- [ ] `config/corpus-identity.json` della root: `owner`, `fullName`, `pagesBase`, `articleShardOwner`, `patRemoteConfig.key`
- [ ] `frontaliere-si-o-no/scripts/lib/corpus-identity.json` (stessi campi) e `section-shard-owners.json` per gli shard `articoli*`
- [ ] `frontaliere-articles/scripts/lib/corpus-repository.mjs`: ripiego di `GITHUB_REPOSITORY`
- [ ] `infra/cloudflare-worker/locale-router.js`: costante `CORPUS_PAGES_OWNER` (con i test del Worker, deploy-worker; sessione SEO, test di parita' con il JSON del sito)
- [ ] `frontaliere-si-o-no/functions/`: costanti col nome del repo corpus (es. `loopClockTable.js`) con il test di parita' sul JSON del sito
- [ ] `frontaliere-operator/kernel/config/corpus-identity.mjs`
- [ ] `frontaliere-si-o-no/.github/workflows/codex-auth-rotate.yml`: target di default e `CODEX_SECRET_WRITER_TOKEN_<OWNER>` negli step che li elencano
- [ ] `config/github-event-routing.json` (root): route e identita' del nuovo owner per il webhook del corpus
- [ ] coordinatore GitHub locale: identita' del nuovo owner (launchd `ch.frontaliere.github-coordinator-<owner>`), poi `bin/github-coordinator-release deploy`; remote dei checkout locali (`git remote set-url`) su entrambi i Mac

Per le modifiche del sito, `bin/where-to-fix <percorso>` dice dove correggere i
file condivisi (i file `identical` si correggono nel sito).

## 4. Secret

Il bootstrap non scrive secret: elenca quelli che mancano sul repo nuovo con la
sorgente.

* `CODEX_AUTH_JSON`: lo riscrive il workflow del sito `codex-auth-rotate`
  (`frontaliere-si-o-no/.github/workflows/codex-auth-rotate.yml`,
  `scripts/ci/codex-auth-rotate.mjs`). Ruota il login ChatGPT della Codex CLI
  e fa `gh secret set` su ogni target. Serve un PAT fine-grained, nell'environment
  `codex-auth-rotation` del sito, `CODEX_SECRET_WRITER_TOKEN_<OWNER>` con
  «Secrets: read and write» sul solo `frontaliere-articles` del nuovo owner (un
  repo di account personale lo amministra solo il suo proprietario). Poi:
  `bin/corpus-account-bootstrap --owner <nuovo> --apply --only frontaliere-articles --dispatch-codex-auth-rotate`
  oppure, a mano, il dispatch del workflow con `force=true` e `targets`
  = `valerielinc-ops/frontaliere-si-o-no <nuovo>/frontaliere-articles`. Non si
  legge ne' si copia il valore.
* **4a. App `frontaliere-automation`: `APP_ID`, `APP_PRIVATE_KEY`** (proprietario;
  id 4131376, owner `valerielinc-ops`, pubblica). Senza il token dell'App il
  post-review/enable del corpus non arruola le PR nell'auto-merge e si ripiega
  su sweep e PAT, piu' lenti. In ordine:
  1. **Installazione sul nuovo account**: `github.com/apps/frontaliere-automation`,
     «Install», sull'account nuovo, solo i repo del corpus. E' un passo distinto
     dal secret: una chiave valida di un'App non installata sul repo non conia nulla.
  2. **Permessi**: in `github.com/settings/installations` (account nuovo) >
     Configure, accettare l'eventuale richiesta di permessi in attesa. Servono
     scrittura su contents, pull requests, workflows e actions. Un'installazione
     con permessi in attesa conia comunque un token, ma senza `workflows: write`
     (o senza data-refresh): il conio lo dice con un `::warning::` nel log.
  3. **Chiave**: dalla pagina dell'App si genera UNA chiave privata (`.pem`),
     dal proprietario nella UI. Il `.pem` sta in un file 0600 con percorso
     assoluto, fuori da ogni repo.
  4. **Secret, SOLO con `--body-file`**:
     `gh secret set APP_ID --repo <owner>/frontaliere-articles --body 4131376`,
     `gh secret set APP_PRIVATE_KEY --repo <owner>/frontaliere-articles --body-file /percorso/assoluto/chiave.pem`.
     Mai `< file` ne' una pipe: il coordinatore non inoltra lo stdin, il comando
     esce 0 e il secret e' la stringa vuota (successo il 2026-12-05: la chiave
     era gia' cancellata e ne e' servita una seconda). Dal 2026-12-05 il client
     rifiuta lo stdin (exit 2), ma un flag globale come `-R` prima del
     sottocomando lo aggira: la regola resta `--body-file`.
  5. **Verifica nel log di una run, non nell'elenco dei secret**: dispatch di
     `gh workflow run auto-merge-enroll-sweep.yml --repo <owner>/frontaliere-articles`
     (parte da `main`), poi nel log dello step di conio `APP_PRIVATE_KEY: ***`
     (con una riga vuota il secret e' vuoto) e
     `mint-app-token: minted installation token for <owner>/frontaliere-articles (...; workflows=write; actions=write; data-refresh=write)`;
     `APP_TOKEN_DATA_REFRESH=true` nel log del post-review. `mint-app-token:
     APP_ID or APP_PRIVATE_KEY missing` = secret vuoto o assente; un
     `::warning::` sui permessi = punto 2; errore di JWT/installazione = punto 1.
  6. **Solo dopo, `rm -P` della `.pem`.** Se la verifica fallisce prima di
     cancellarla, si corregge e si riprova con lo stesso file; dopo la
     cancellazione serve una chiave nuova.
  Regola di sicurezza: la chiave privata dell'App NON entra mai in un job che
  esegue codice delle PR (da li' si coniano token per tutte le installazioni): il
  conio resta nel job `post-review` separato e nello sweep su `main`. Verifica
  dei soli nomi: `gh api repos/<owner>/frontaliere-articles/actions/secrets --jq '.secrets[].name'`
  elenca `APP_ID` e `APP_PRIVATE_KEY`. Non e' nel bootstrap perche' la chiave la
  genera solo il proprietario dalla UI e un secret non e' leggibile: nessuna
  lettura-prima-di-scrivere possibile, quindi un secondo giro non sarebbe
  idempotente in modo verificabile. Il bootstrap segnala solo i nomi mancanti.
  Con la chiave appena impostata e la quota dei runner satura il job
  post-review puo' aspettare in coda fino a 30 minuti: non e' la chiave
  (leggere `piano/impl/AM1.md` della migrazione); se l'auto-merge non e' attivo 10
  minuti dopo `## LGTM`, `gh pr merge <N> --auto --squash` a mano.
* **4b. `CODEX_AUTH_JSON`**: vedi sopra.
* **4c. Chiavi di deploy degli shard** (8 repo `frontaliere-articoli{frontaliere,svizzera}-{it,en,de,fr}`;
  proprietario o agente con il PAT dell'owner). La parte privata e' un secret
  del sito (`valerielinc-ops/frontaliere-si-o-no`): `SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY`
  (es. `SHARD_ARTICOLISVIZZERA_IT_DEPLOY_KEY`). I secret `SHARD_{URI,VAUD,VALLESE}_*`
  degli shard che restano su `valerielinc-ops` stanno invece nell'environment
  `shard-secrets-overflow` del sito (`--env shard-secrets-overflow`): non
  cambiano con l'account del corpus, ma sono stati vuoti per la stessa trappola
  (30-11 e 05-12) e il censimento qui sotto li copre.
  * All'esportazione del 2026-12-05 gli shard di `consolatoliechtenstein-art`
    non hanno chiavi (il sito scrive con il PAT dell'owner via HTTPS): se
    l'esportazione ne contiene, il bootstrap registra la parte pubblica
    esportata (passo `chiavi-deploy`), cosi' i secret privati continuano a
    funzionare.
  * GitHub rifiuta la stessa chiave pubblica su piu' repo (422 «key is already
    in use»), anche se l'account vecchio e' sospeso. In quel caso serve una
    coppia nuova per shard, in una cartella 0700 fuori dai repo:
    `ssh-keygen -t ed25519 -N '' -f /tmp/<cartella>/k` (pubblica `k.pub`,
    privata `k`);
    pubblica: `gh api -X POST repos/<owner>/<shard>/keys -f title=<titolo> -f key="$(cat /tmp/<cartella>/k.pub)" -F read_only=false`
    (e' un `-f`, non uno stdin);
    privata: `gh secret set SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY --repo valerielinc-ops/frontaliere-si-o-no --body-file /tmp/<cartella>/k`
    (percorso assoluto, file 0600; mai `< file`).
  * **Verifica prima di cancellare qualsiasi chiave sorgente**: nel log di una
    `deploy-publish` del sito (la run grande) conta, per ogni nome di
    `gh secret list`, le righe `NAME: ***` (valorizzato) e quelle `NAME: ` vuote
    (secret vuoto, come l'`APP_PRIVATE_KEY` del 2026-12-05); le 20 chiavi
    (8 `SHARD_ARTICOLI*` + 12 uri/vaud/vallese) devono essere tutte `***`.
    Poi `gh api repos/<owner>/<shard>/keys --jq '.[].title'` per ogni shard e un
    push di prova dello shard dal workflow. Solo allora `rm -P` delle coppie
    generate e della cartella. Se uno shard e' ancora vuoto: lo shard riceve
    i push col PAT di riserva e nessun errore evidente.
  * Non e' nel bootstrap perche' scrive secret del sito e la lettura non e'
    possibile (stessa ragione di 4a): il bootstrap registra le chiavi
    esportate e basta.
* **4d. Webhook del corpus** (lo crea il bootstrap, passo `webhook`, se
  `FRONTALIERE_GH_WEBHOOK_SECRET` e' nell'ambiente: `source bin/rc-env.sh`).
  Punta a `https://gh-default.frontaliereticino.ch/github/webhook`, stesso
  secret ed eventi del sito. Resta a mano: aggiungere l'identita' e le route
  del nuovo owner in `config/github-event-routing.json` (root) e
  `bin/github-coordinator-release deploy`. Verifica: consegne 2xx in
  `gh api repos/<owner>/frontaliere-articles/hooks/<id>/deliveries --jq '.[0].status_code'`
  e `webhookEvents` > 0 in `bin/gh-frontaliere status`. Il bootstrap controlla
  solo URL, eventi e stato: se il webhook c'e' gia' (stesso URL) non lo
  ricrea e non riscrive il secret, che non e' leggibile; con un secret sbagliato
  le consegne danno 401 nelle `deliveries`, e allora si ricrea il webhook.
* **4e. Secret scanning** (lo abilita il bootstrap, passo `secret-scanning`,
  vedi sezione 1: solo la rilevazione, push protection spenta). Verifica:
  `gh api -X GET repos/<owner>/frontaliere-articles --jq '.security_and_analysis.secret_scanning.status'`
  = `enabled` su corpus e 8 shard; il workflow `secret-scanning-sweep` del sito
  smette di essere rosso dopo la prima run.
* Qualsiasi altro secret: nessuna sorgente nota, il valore non e' mai stato
  esportato; va reinserito dal proprietario dalla sua fonte originale.

## 5. Verifica finale

Prima di accendere Actions:

```bash
bin/corpus-account-bootstrap --owner <nuovo> --apply     # secondo giro: tutti "unchanged"
node frontaliere-si-o-no/scripts/ci/audit-corpus-identity-refs.mjs   # 0 riferimenti runtime al vecchio owner
bin/gh-frontaliere health --alert-only                   # coordinatori e identita' sani
gh api -X GET repos/<nuovo>/frontaliere-articles --jq '.default_branch'   # main
```

Poi `bin/corpus-account-bootstrap --owner <nuovo> --apply --enable-actions`.

Controlli del 2026-12-05 da ripetere dopo `--enable-actions`: workflow registrati
uguali ai file di `main` (117) e `translate-pending.yml` `active`; policy Actions
presente con `enforcement: active`; run con `pull_request_target` (per esempio
`enable-native-automerge`) che partono con job invece di `startup_failure`;
conio dell'App nel log (4a); `roles/datastore.user` sul service account CI
(sezione 2); 20 deploy key `***` (4c); secret scanning `enabled` (4e).

### Quota del PAT (diagnosi dei 403)

* Il PAT dell'owner ha **5.000 richieste REST l'ora**, ed e' la stessa quota
  della CI del corpus: `bin/gh-consolato` e il bootstrap la consumano.
* Con dei 403 sul corpus: prima `bin/gh-consolato api rate_limit` (gratuito,
  guarda `remaining` e `reset`). `remaining=0` e' quota esaurita, non
  sospensione ne' token rotto; il messaggio 403 «suspended» e' un'altra cosa.
* Per un job critico fallito: `gh run rerun --failed` dopo il reset.
* Un consumo costante sopra 100 richieste al minuto e' quasi sempre un ciclo
  di attesa moltiplicato per la concorrenza. Il 2026-12-05 la quota si
  esauriva ogni ora (circa 6.500/h di domanda) soprattutto per `watchPublisherRun`
  (`scripts/ci/cover-publisher-drain.mjs`): un `gh run view` ogni 2 s, per 2-3
  sezioni, per 15 minuti, contro publisher sempre in coda (corpus #165: backoff
  30-120 s, da 137-175 a 20-40 richieste/min). Cercalo nei workflow (`sleep`/`setTimeout`
  piccoli attorno a `gh`) e misura per fase la serie `RATE_LIMIT_BUDGET` dei log
  prima di spostare identita' o aggiungere tetti. Dettagli:
  `piano/impl/QP1.md` e `QP2.md` della migrazione.

Criteri di chiusura (stessi della migrazione 2026-12):

1. `audit-corpus-identity-refs`: 0 righe runtime con il vecchio owner su sito, corpus, root e operator (restano lecite fixture, link storici a issue/PR/run, allowlist di autori fidati accanto al nuovo owner).
2. Ramo predefinito del corpus = `main`; tutti i workflow registrati e ogni cron con almeno una run `schedule` nelle 24 h.
3. 48 ore senza «GITHUB_PAT failed to load», senza 403 «suspended» e senza errori di federazione WIF.
4. `publish-api` verde, `manifest.json` servito da Pages del nuovo owner con `commit` e `counts` uguali all'ultimo noto.
5. Webhook del corpus con consegne 2xx; `webhookEvents` del coordinatore > 0.
6. Pages degli 8 shard a 200, il Worker serve le sezioni dal nuovo `pagesBase`.
7. Remote dei checkout locali sul nuovo owner e un secondo Mac che lo ripristina da zero (`git clone` + `npx -y tsx@4 scripts/build-api.mjs` in `frontaliere-articles`).
8. Il backup giornaliero gira sul nuovo owner (`bin/corpus-account-backup status`).

## 6. Cosa il kit non copre

* Issue, PR e commenti del vecchio account: non sono nel mirror (nemmeno le
  esportazioni). I numeri storici restano riferimenti testuali.
* Il contenuto dei secret e del Remote Config.
* DNS: gli shard articoli usano Pages `github.io` senza CNAME; eventuali
  `cname` esportati vengono riapplicati, ma il TXT di verifica del dominio e
  i CNAME `origin-*` si gestiscono su Cloudflare.
* Gli shard uri/vaud/vallese (`valerielinc-ops`).
* I repo del vecchio account non elencati nell'inventario
  (`bin/corpus-account-lib.mjs`, funzione `inventory`): aggiungerli li' se ne
  nascono altri.
