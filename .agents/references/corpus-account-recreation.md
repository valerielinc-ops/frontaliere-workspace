# Ricreare l'account del corpus su un owner nuovo

Runbook per il caso in cui l'account GitHub che ospita il corpus venga
sospeso o cancellato (successo il 2026-11-29 a `nanakokyobashi-rgb`: la
migrazione su `consolatoliechtenstein-art` perse 933 commit di storia perche'
non c'era un mirror completo, e richiese giorni). Con il kit la ricreazione e'
una procedura di ore, di cui la parte lunga e' un `git push`.

Il kit sono due comandi e un mirror giornaliero:

| Pezzo | Cosa fa |
|---|---|
| `bin/corpus-account-backup` | mirror bare completo di 12 repo + esportazione giornaliera delle impostazioni (launch agent alle 04:10) |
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
* Repo coperti (12): `frontaliere-articles`, gli 8 shard
  `frontaliere-articolifrontaliere-{it,en,de,fr}` e
  `frontaliere-articolisvizzera-{it,en,de,fr}`, `frontaliere-reddit-devvit`
  (privato: si legge con l'helper credenziali di `gh`),
  `frontaliere-actions-parity`, `frontaliere-editorial-pages-staging`. Gli
  shard uri/vaud/vallese stanno su `valerielinc-ops` e non sono coperti.
* Il mirror include anche `refs/pull/*` (e' una copia completa); e' il
  bootstrap a escluderli dal push.
* Esportazione: default branch, descrizione/topic/visibilita', metodi di
  merge, `allow_auto_merge`/`delete_branch_on_merge`, Pages, permessi Actions
  e dei workflow, variabili (nome e valore), NOMI dei secret, label, webhook
  (mai il secret), ruleset, collaboratori, chiavi di deploy (parte pubblica).
  Nessun valore di secret viene mai letto.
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
| 5 | proprietario | Installare la GitHub App `frontaliere-automation` sul nuovo account; secret `APP_ID` e `APP_PRIVATE_KEY` sul corpus | 10 min |
| 6 | proprietario | Provider WIF GCP: aggiornare la condizione (comandi stampati dal bootstrap, sezione 2) | 10 min |
| 7 | agente | PR di codice dalla checklist (sezione 3), in parallelo tra loro | 2-4 h con review |
| 8 | proprietario/agente | `CODEX_AUTH_JSON`: sezione 4 | 15 min |
| 9 | agente | Verifica (sezione 5), poi `--apply --enable-actions` | 30 min |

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
  ruleset, invito a `valerielinc-ops` (write su corpus, devvit e repo di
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
* Se un push rifiuta (storia divergente, scope `workflow` mancante al PAT), il
  passo fallisce con l'errore di git e il bootstrap prosegue sugli altri repo;
  si corregge la causa e si rilancia.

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

(stesso binding per `jobs-source-relay-ci@`). Se l'attributo mappato non e'
`attribute.repository`, adattare il `--member`. Non rimuovere il vecchio owner
finche' non e' provata una run con il nuovo.

## 3. Modifiche di codice (una PR per repo, nel loro ciclo di review)

Una riga ciascuna, nell'ordine in cui il bootstrap le stampa:

- [ ] `config/corpus-identity.json` della root: `owner`, `fullName`, `pagesBase`, `articleShardOwner`, `patRemoteConfig.key`
- [ ] `frontaliere-si-o-no/scripts/lib/corpus-identity.json` (stessi campi) e `section-shard-owners.json` per gli shard `articoli*`
- [ ] `frontaliere-articles/scripts/lib/corpus-repository.mjs`: ripiego di `GITHUB_REPOSITORY`
- [ ] `infra/cloudflare-worker/locale-router.js`: costante `CORPUS_PAGES_OWNER` (con i test del Worker, deploy-worker)
- [ ] `frontaliere-si-o-no/functions/`: costanti col nome del repo corpus (es. `loopClockTable.js`) con il test di parita' sul JSON del sito
- [ ] `frontaliere-operator/kernel/config/corpus-identity.mjs`
- [ ] `frontaliere-si-o-no/.github/workflows/codex-auth-rotate.yml`: target di default e `CODEX_SECRET_WRITER_TOKEN_<OWNER>` negli step che li elencano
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
* `APP_ID`, `APP_PRIVATE_KEY`: installazione dell'App `frontaliere-automation`
  sul nuovo account (passo 5).
* Chiavi di deploy degli shard: all'esportazione del 2026-12-05 gli shard di
  `consolatoliechtenstein-art` non ne hanno (il sito scrive con il PAT dell'owner via
  HTTPS), quindi il passo e' vuoto; se in futuro ne compaiono, il bootstrap registra la parte pubblica
  esportata, cosi' i secret `SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY` del sito (la
  parte privata) continuano a funzionare. GitHub accetta una chiave pubblica
  su un solo repo: se l'account vecchio esiste ancora (sospeso) risponde
  422 «key is already in use»; in quel caso generare una coppia nuova per
  shard (`ssh-keygen -t ed25519`), aggiungere la pubblica al repo, aggiornare il
  secret del sito con `gh secret set --repo valerielinc-ops/frontaliere-si-o-no`.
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
