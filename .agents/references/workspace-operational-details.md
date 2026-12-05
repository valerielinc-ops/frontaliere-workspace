# Dettagli operativi del workspace frontaliereticino.ch

Questo documento conserva cronologia, misure, diagnosi e procedure estese che
non devono occupare il contesto iniziale di ogni sessione. Leggerne soltanto la
sezione pertinente quando `CLAUDE.md` la richiama o quando serve ricostruire il
motivo di una regola.

Due repo che si parlano via HTTP, non via import. Tutto quello che segue e' stato
verificato leggendo i repo, non dedotto dai nomi.

## Decisione operativa: invio email senza cap artificiale (2026-10-28)

Il sender dei job alert deve considerare tutti gli alert eleggibili in ordine di
engagement e inviare tutto l'inviabile fino alla quota reale del cascade/provider.
`JOB_ALERT_MAX_EMAILS_PER_RUN` e il vecchio cap fisso di 1.000 non sono una
soluzione di memoria e non vanno reintrodotti: i candidati non si tagliano prima
del matching, perché zero-match, deduplica e live-link scaduti non consumano una
email. La memoria si protegge con batch di pianificazione bounded, rilascio di
match/render dopo ogni batch e code/cache di preflight compattate; quota e
memoria sono due problemi distinti.

Il conteggio dei documenti grezzi non equivale all'audience newsletter. La
misurazione di produzione del 2026-10-28 ha contato 15.967 documenti
`newsletter_subscribers` e 10.631 destinatari eleggibili: 5.064 esclusi per
stato newsletter (`unsubscribed` 2.652, `expired` 1.474, `inactive` 744,
`bounced` 175, `complained` 18, `suppressed` 1), 30 per stop globale/cross-channel
e 242 senza base di iscrizione (documenti profilo-only; quattro con il solo
ancoraggio saved-jobs). Queste esclusioni sono regole di consenso/soppressione,
non un difetto tecnico da aggirare per aumentare la revenue. L'obiettivo è
raggiungere ogni destinatario eleggibile, non spedire a tutti i documenti grezzi.
Il sender deve mantenere il breakdown per fase nei log, così un calo futuro si
può distinguere tra policy, quota provider, matching, deduplica e errore tecnico.
Un conteggio giornaliero di circa 900 newsletter può essere soltanto il residuo
non ancora inviato della campagna in resume (o un'altra superficie di invio): non
va usato come proxy dell'audience eleggibile totale. Job alert generici e
CompanyAlert hanno sender e partizioni distinti.

## Incidente da ricordare: statico scaduto vs hydration SPA (2026-10-28)

Una pagina offerta scaduta puo' servire HTML/CSS SSG corretti (`ft-expired-*`) e
poi tornare alla vecchia vista attiva appena React fa hydration: `JobBoard` trova
lo stesso slug nel dataset live e il ramo `if (selectedJob)` prevale sul ramo
`JobExpiredView`. Un `curl` dei marker statici quindi non basta. Per ogni fix di
questa classe verificare anche con Chromium dopo hydration che esistano
`.ft-expired-page`/`.ft-expired-shell` e che la vista attiva non abbia preso il
controllo; il runtime deve dare priorita' a `isSeededExpiredDetail` e lasciare
`selectedJob` nullo. La causa e' di precedenza runtime, non di cache CSS.

## Da dove si apre la sessione

La root del workspace e' **`~/Projects/frontaliere`**, ed e' da li' che vanno
lanciati Claude Code o Codex — non da dentro un repo, e non da `~/Projects`.

`.backlog/` (nella root) tiene lo stato delle sessioni lunghe — il resto del contenuto
della root (agenti, secret, gh-consolato, i due repo figli) e' spiegato in dettaglio piu'
sotto in questo stesso file.

Aprirla dalla root e' cio' che rende possibile il lavoro che **attraversa** i due
repo — ed e' il caso normale, non l'eccezione: per `mode: identical` la fix va sul
sito e scende al corpus (vedi «Il ciclo agentico e' condiviso»), e per il
`SiteShellContract` le due meta' vanno spedite nello stesso giro. Da dentro un
repo solo, l'altra meta' non e' nemmeno visibile.

I due repo **restano indipendenti**: hanno il loro `.git`, i loro branch, le loro
PR. La root non li contiene in git — li gitignora (vedi `.gitignore`). Un terzo
repo domani si aggiunge clonandolo qui dentro e aggiungendo una riga a quel file.

I percorsi di questo documento sono relativi alla root, quindi
`frontaliere-si-o-no/...` significa `~/Projects/frontaliere/frontaliere-si-o-no/...`.

## I due repo

| Cartella | Origin | Cos'e' |
|---|---|---|
| `frontaliere-si-o-no/` | `valerielinc-ops/frontaliere-si-o-no` | Il sito + la SPA (stack e conteggi in `package.json`/`.github/workflows`). |
| `frontaliere-articles/` | `consolatoliechtenstein-art/frontaliere-articles` | Copia mirrorata del corpus + engine, che pubblica la superficie dati. Vedi la sezione sotto: e' un mirror, non l'originale. |

C'e' anche un terzo repo, piu' piccolo e indipendente dal ciclo sopra:
`frontaliere-reddit-devvit/` (`consolatoliechtenstein-art/frontaliere-reddit-devvit`, privato,
push aggiunto il 2026-08-25) — l'app Devvit che posta i nuovi articoli del blog su
r/frontaliere, sostituendo il poster API-key bloccato dalla review Data Access
Request di Reddit. Nessun `.git` prima di quella data: era lavoro locale non
backuppato, spinto su un repo proprio perche' non c'e' motivo di tenerlo a rischio
di sparire con la macchina. `devvit upload` resta fermo su una reCAPTCHA
manuale allo step di registrazione app — non automatizzabile da qui.

Su **questa** macchina il clone del sito e' **completo**, non shallow: 94.023 commit
di storia, `.git` da 15 GB (misurato il 2026-08-18). Questo cambia in meglio diverse
cose che sul vecchio laptop erano trappole — vedi «Push e PR: qui il clone e'
completo». Se leggi da qualche parte che «il clone e' shallow e `git log` vede un
commit solo», quella riga descrive il laptop vecchio, non questo.

## Il confine tra i due — e perche' e' cosi'

Il corpus pubblica **JSON su HTTP**, e il sito non tocca mai questi sorgenti a
build time. E' quel confine a lasciare i due repo su cicli di deploy distinti:
un articolo atterra e va live senza che il sito faccia un deploy.

Non e' una preferenza stilistica. L'accoppiamento precedente spediva il registro
come modulo ES: pubblicato fuori build come bundle esbuild, il modulo esportava
una forma diversa da quella attesa, il pick risolveva `undefined`, e **ogni
pagina articolo e' rimasta sullo skeleton di caricamento senza un errore in
console**. Un documento JSON non ha una forma di modulo su cui litigare.
Se ti viene la tentazione di importare `frontaliere-articles/content/**` dentro
il sito, e' quella la storia che stai per ripetere.

### Il ciclo, che gira in DUE direzioni

Attenzione all'asimmetria, perche' il README del corpus da solo la nasconde:
il **codice** scende dal sito al corpus, i **dati** risalgono dal corpus al sito.

```
frontaliere-si-o-no/packages/articles          ← la sorgente di verita' del corpus + engine
   │
   │  mirror-articles-corpus.yml  (workflow_dispatch, MANUALE, serve ARTICLES_REPO_PAT)
   ↓
consolatoliechtenstein-art/frontaliere-articles ← una copia mirrorata, non l'originale
   │
   │  publish-api.yml  (push su main che tocca content/, engine/, scripts/build-api.mjs)
   ├─> build-api.mjs  →  dist/api/  →  GitHub Pages
   ├─> upload su R2   →  cdn.frontaliereticino.ch  →  cf-purge-cache.mjs
   └─> repository_dispatch `articles-published`
          ↓
frontaliere-si-o-no/.github/workflows/sync-articles-sitemaps.yml
   (dispatch + cron 5:23 e 17:23 come rete di sicurezza + workflow_dispatch)
```

Quindi: **una modifica all'engine si fa in `packages/articles` del sito**, non nel
repo del corpus — li' verrebbe sovrascritta al mirror successivo. Il mirror e'
manuale (`workflow_dispatch`), quindi i due lati possono divergere in silenzio.

Il confine e' testato: `tests/packages-articles-confinement.test.ts` verifica —
via AST TypeScript, non regex — che `packages/articles` non importi mai nulla
fuori dalla propria cartella se non builtin Node e le proprie dipendenze
dichiarate. Tutto il resto passa da `SiteShellContract`
(`packages/articles/engine/siteShell.ts`).

La superficie pubblica sotto `dist/api/`: `manifest.json`, `articles.json`,
`swiss-articles.json`, `meta-<locale>.json`, `meta-ch-<locale>.json`,
`slugs.json`, le sitemap blog, dieci feed RSS, `news-ticker-live.json`.
Locali: `it`, `en`, `de`, `fr`.

**Leggi `manifest.json` per primo**: `commit` identifica lo stato esatto del
corpus e `counts` permette di rifiutare un set troncato prima di usarlo.

## Gli shard che NON vanno clonati

Circa 100 repo `frontaliere-<cantone>-<locale>` (26 cantoni × 4 locali) piu'
`frontaliere-articoli*-<locale>`, divisi tra i due account. Sono **target di
deploy generati**, serviti solo dal Worker Cloudflare — descritti "Worker-only"
nei loro README. Pesano 20-26 GB l'uno: `frontaliere-de` e' 23,8 GB,
`frontaliere-ticino-it` 19,6 GB. Non clonarli. Se ti serve vederne il
contenuto, usa l'API GitHub o `curl` sul sito pubblicato.

C'e' anche `valerielinc-ops/frontaliere-cdn` (~520 MB), l'asset host su GitHub
Pages/Fastly.

## Credenziali

Nessun secret sta nei file. Tutto vive in **Firebase Remote Config**, progetto
`frontaliere-ticino` — ~90 parametri: provider LLM, traduttori, Cloudflare/R2,
email, social, analytics.

Il setup e' **gia' fatto**. Il service account
(`gsc-service-account@frontaliere-ticino.iam.gserviceaccount.com`) sta in
`~/.config/frontaliere/sa-frontaliere-ticino.json` (chmod 600), gcloud e'
autenticato con quello, e `.bash_profile` esporta gia'
`GOOGLE_APPLICATION_CREDENTIALS`.

E' il service account **universale** del progetto, per scelta esplicita del
proprietario: nonostante il nome, non e' limitato alla Search Console. Ha 15
ruoli, tra cui `datastore.owner`, `firebaseauth.admin`, `cloudfunctions.admin`,
`storage.admin` e `resourcemanager.projectIamAdmin` — quest'ultimo lo rende
equivalente a un owner del progetto, perche' puo' assegnare ruoli a se stesso.

Trattalo di conseguenza: qualunque comando che lo usa gira con pieni poteri
sulla produzione, dati utente compresi. Per leggere Remote Config ne basterebbe
uno solo (`firebaseremoteconfig.viewer`), quindi il rischio non e' nel lavoro
quotidiano ma in un comando distratto. Niente `gcloud`/`firebase` distruttivi
senza sapere esattamente cosa toccano, e la chiave non esce da
`~/.config/frontaliere/`.

In ogni shell dove servono i secret:

```bash
source bin/rc-env.sh     # → 92 variabili su 113 parametri RC (misurato 2026-08-18)
```

`GOOGLE_APPLICATION_CREDENTIALS` **non** e' esportata nel profilo della shell,
come invece era sul laptop vecchio (`.bash_profile`). Vale solo nelle sessioni
aperte da questa root e **non** negli altri progetti sotto `~/Projects`. E'
deliberato: quella variabile punta a una chiave equivalente a un owner di
produzione, e un export globale la rende attiva anche dove non c'entra niente.
Per le shell manuali non serve comunque — `bin/rc-env.sh` mette lo stesso
default da solo se la variabile non c'e'.

Come arriva alle sessioni, senza path legati a un utente (i Mac del proprietario
hanno utenti diversi: `saggesel` sul laptop principale, `luigisaggese` sull'host
agenti; il blocco `env` di Claude e la tabella `set` di Codex non espandono
`$HOME`):

- **Claude Code**: l'hook `SessionStart` esegue `bin/session-env.sh`, che scrive
  in `$CLAUDE_ENV_FILE` `GOOGLE_APPLICATION_CREDENTIALS=$HOME/.config/frontaliere/sa-frontaliere-ticino.json`
  (se il file esiste) e `WORKSPACE` ricavato dalla posizione dello script. Un
  valore gia' presente, per esempio da `.claude/settings.local.json`, vince.
- **Codex**: i due valori stanno in `[shell_environment_policy.set]` del
  `~/.codex/config.toml` di ciascuna macchina. Il `.codex/config.toml` del
  progetto non li contiene: e' il layer piu' specifico e un path assoluto li'
  sovrascriverebbe quello giusto della macchina.
- `tests/session-env.test.mjs` (job `sanity`) fallisce se in
  `.claude/settings.json` o in `.codex/` ricompare un `/Users/<utente>`.

(La shell dell'utente qui e' **zsh**, non bash: il `.bash_profile` del bundle di
migrazione non verrebbe nemmeno letto. `gcloud` arriva gia' dal `brew shellenv`
di `.zprofile`, quindi di quel file non serviva niente.)

Se il file della chiave sparisce, riscaricalo dalla console Firebase del
progetto `frontaliere-ticino` e rimettilo a quel percorso con `chmod 600`.

Il ponte Remote Config → env e' `frontaliere-articles/generator/scripts/load-rc-env.mjs`,
ed e' l'**unico**: un parametro che non compare nella sua mappa `RC_TO_ENV`
resta `undefined` per chi lo legge da `process.env`, per quanto sia impostato in
Remote Config. Se aggiungi un secret, mappalo li' o e' inerte.

Due comportamenti che confondono se non li conosci:

- Una variabile **gia' presente** nell'ambiente non viene sovrascritta dal
  valore di Remote Config. E' voluto (permette l'override nei workflow), ma in
  locale significa che una `export` vecchia in `.bash_profile` vince in
  silenzio.
- Il loader **esce 0 anche quando non carica niente** — non deve mai rompere un
  workflow. In locale un fallimento di auth e' quindi indistinguibile da un
  successo. `bin/rc-env.sh` aggiunge il controllo che manca.
- Il checkout principale del corpus e' **sparse** e il suo elenco si allunga a
  mano: un import nuovo del loader resta fuori dal disco e node muore prima di
  leggere Remote Config (il 2026-09-17 mancava il loader stesso, il 2026-10-08
  `lib/source-copy-guard.mjs`, nascosto per un giorno dalla cache del
  portachiavi). `bin/rc-env.sh` lo ripara con `bin/rc-loader-closure.mjs`, che
  segue gli import relativi del loader e aggiunge al checkout sparse i moduli
  tracciati mancanti; con `--check` li elenca senza toccare nulla. Un modulo
  cancellato dal disco non viene ripristinato: viene nominato, con il comando.
  Uno stato d'uscita del loader diverso da 0 e' node che non l'ha caricato, e
  `rc-env.sh` lo dice invece di parlare di auth.

Il file `.env.example` del sito contiene solo la config Firebase pubblica
(`VITE_FIREBASE_*`). Nessun secret li' dentro, per design.

## Candidature assistite: retry e deploy

- Una correzione del runner dell'Action, una volta su `main`, si può rilanciare
  subito: non occorre attendere il deploy del sito. Il runner viene eseguito da
  GitHub Actions; il deploy del sito non ne pubblica né ne sblocca il codice.
  Se cambia anche la Cloud Function owner, il suo deploy resta separato e non
  viene sostituito da quello del sito.
- Per riprovare un invio in `owner_takeover` o `candidate_handoff`, usare
  l'azione owner `automationRetrySubmit` tramite
  `manageAssistedApplicationAdmin`: registra la transizione a `submitting` e
  poi avvia l'Action. Un dispatch grezzo `mode=submit` mentre il flow non è già
  `submitting` viene ignorato dal runner.
- Un run verde non prova che la candidatura sia stata inviata: verificare lo
  stato finale del flow e `submittedAt` sull'ordine.

## Comandi

```bash
# corpus articoli
cd frontaliere-articles
npx -y tsx@4 scripts/build-api.mjs   # genera dist/api/
```

Sito: comandi npm standard (`install`/`dev`/`test`/`build:fast`), vedi `scripts` in
`frontaliere-si-o-no/package.json`.

`tsx` e non `node` per il corpus: i sorgenti usano specificatori relativi senza
estensione, che Node ESM puro non risolve.

### Coda deploy del sito

`deploy.yml` e `deploy-publish.yml` si rilanciano dal proprio ciclo e dal
workflow di riconciliazione: gli agenti non devono accodarli con
`gh workflow run` né con il POST REST a `actions/workflows/*/dispatches`. Il
coordinatore root rifiuta entrambi i formati. Solo il proprietario può fare una
recovery verificata usando l'override esplicito
`FRONTALIERE_OWNER_DEPLOY_DISPATCH=I_UNDERSTAND_DEPLOY_DISPATCH`, mai inserito
in script o workflow agentici.

## Pushare e aprire PR: i due repo NON si comportano allo stesso modo

Sono di **due account diversi**, e questo cambia i comandi. `gh` e' autenticato come
`valerielinc-ops`, che pero' ha accesso a entrambi:

| repo | owner | push | admin | merge delle PR |
|---|---|---|---|---|
| `frontaliere-si-o-no` | `valerielinc-ops` | si' | **si'** | **mai a mano** — `tests` verde → `pr-review-loop` → auto-merge su `## LGTM` |
| `frontaliere-articles` | `consolatoliechtenstein-art` | si' | **no** | **come il sito**: `tests` verde → review → auto-merge su `## LGTM` |
| `frontaliere-workspace` (root) | `valerielinc-ops` | si' | **si'** | nessuna review: `gh pr merge <N> --auto --squash`, GitHub mergia quando `sanity` (`PR sanity`) e' verde |

Il check `sanity` del repo root e' obbligatorio dal 2026-10-02 per il ruleset
`main: check sanity obbligatorio (auto-merge)` (id 24351027) su `main`, con
bypass `always` per il ruolo admin: senza check obbligatori `--auto` mergiava
subito, senza aspettare la CI. Il bypass tiene possibili i push diretti degli
owner, ma un merge di PR da parte degli agenti passa sempre da `--auto`.

**`gh` va sempre puntato esplicitamente sul corpus.** Da un worktree di
`frontaliere-articles`, `gh` inferisce il repo dal remote e di solito funziona, ma
qualunque comando lanciato da altrove (o con `-R` sottinteso) finisce sul repo del
sito senza avvisare:

```bash
gh pr create --repo consolatoliechtenstein-art/frontaliere-articles --base main --head <branch> ...
gh pr list   --repo consolatoliechtenstein-art/frontaliere-articles --state open
gh run list  --repo consolatoliechtenstein-art/frontaliere-articles --workflow=publish-api.yml
```

### Permessi sull'account del corpus e identita' dell'owner

Corpus e Devvit sono passati dall'account `nanakokyobashi-rgb` (sospeso il
2026-11-29, `GITHUB_PAT_NANAKO` morto, dismesso il 2026-12-05) a
`consolatoliechtenstein-art`. Diritti di `valerielinc-ops` misurati il
2026-12-05: **push** su `frontaliere-articles` e `frontaliere-reddit-devvit`,
sola **lettura** sugli 8 shard articoli (il sito ci scrive con le deploy key e
col PAT dell'owner). Gli shard uri/vaud/vallese restano su `valerielinc-ops`.

Un `gh` o un `git push` normale sugli 8 shard articoli torna **403**, che su un
repo pubblico si legge come un problema di token e non lo e': e' l'account a non
avere il diritto. Il rimedio e' l'identita' dell'owner, che passa dal
coordinatore e non da un token nella sessione:

```bash
bin/gh-consolato api -X GET repos/consolatoliechtenstein-art/frontaliere-articles --jq .permissions
```

Il PAT dell'owner sta nel namespace `firebase-server` di Remote Config, chiave
`GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART` (senza scadenza), letta dal coordinatore
launchd `ch.frontaliere.github-coordinator-consolatoliechtenstein-art`. Namespace
e chiave sono in `config/corpus-identity.json`. La quota e' **condivisa con la
CI del corpus**: per letture, PR e commenti usa il `gh` normale (identita'
`default`) e tieni `bin/gh-consolato` per cio' che richiede davvero l'owner.
Per questo `bin/gh-consolato` non e' il default: sul corpus il `gh` normale basta
e lascia le tracce sull'account giusto.

*Storico (2026-08-18, account nanako):* `valerielinc-ops` aveva WRITE su 10 dei
21 repo di nanako e sola lettura sugli altri 11 (shard
`frontaliere-{uri,vallese,vaud}-{de,fr,en}` e `frontaliere-{vallese,vaud}-it`),
risolto con `GITHUB_PAT_NANAKO`.

In pratica la distinzione conta poco: gli shard sono target di deploy generati e
non si toccano a mano (vedi «Gli shard che NON vanno clonati»). Se serve
sistemare la cosa alla radice, e' il proprietario a dover aggiungere
`valerielinc-ops` come collaboratore su quegli 11 — non e' automatizzabile da qui,
perche' richiede admin che questo account non ha.

**Sul corpus ORA c'e' l'agente** (aggiornato il 2026-08-08). La riga che diceva
«niente review automatica, niente fixer, l'auto-merge copre solo
`engine-lockstep-auto`» descriveva il repo prima della PR #13, che ha portato
l'intero ciclo del sito: `pr-review-loop`, `auto-merge-on-lgtm`, `auto-merge-sweep`,
`pr-autorebase`, `pr-redflag-fixer`, `issue-fix`, `issue-triage`, `stale-pr-rescuer`,
`recycle-stale-prs`, `loop-drift-check`. Misurato: la PR #37 e' stata aperta,
revisionata da `claude` con `## LGTM` e **auto-mergiata in 8 minuti**, senza che
nessuno la toccasse.

Quindi non serve piu' mergiare a mano, e soprattutto **non si mergia a mano una PR
che l'auto-merge sta per prendere**. Resta vero il rischio opposto, che e' la
ragione della sezione «Lo stato orfano» piu' sotto: cio' che il ciclo *salta*
— le draft — non lo prende nessuno.

Su `admin=false` per il corpus: non si possono cambiare i settaggi del repo ne'
toccare Pages degli shard. Se serve, e' lavoro del proprietario.

### Push e PR: qui il clone e' completo, e le trappole del vecchio laptop NON valgono

Il laptop vecchio aveva il sito in clone shallow (`--depth=1`), e da li' nascevano
tre trappole che **su questa macchina non si presentano**, perche' il clone e'
completo (94.023 commit, `.git` 15 GB, `git rev-parse --is-shallow-repository` →
`false`, misurato il 2026-08-18):

| Sintomo sul laptop vecchio | Qui |
|---|---|
| `gh pr create` abortiva con «you must first push the current branch» anche a branch gia' pushato | non succede — ma `--head "$(git rev-parse --abbrev-ref HEAD)"` resta innocuo e vale la pena tenerlo |
| `git push --force-with-lease` falliva con «stale info» | funziona: c'e' storia condivisa e ci sono le remote-tracking ref |
| `git push` normale si piantava 40-85 minuti a 1,9 GB di RSS (#5258), per colpa di `pack-objects --thin --shallow` | non si applica: la causa era proprio l'assenza di basi utili nel pack shallow |

Quindi qui si pusha normalmente. **Non** riesumare
`git -c pack.window=0 ... --no-thin --force` per abitudine: quei flag includono un
`--force` che su un clone sano serve solo a fare danni.

Resta vero, e va misurato prima di allarmarsi: `.git` a 15 GB e' molto, e i
remote-tracking ref morti inchiodano un pack ciascuno — c'e' un ricordo dedicato
al repack che ne ha liberati ~18 GB. Ma e' manutenzione, non un blocco al push.

Se un giorno il clone tornasse shallow (ri-clonato con `--depth=1` per spazio), le
tre righe della colonna di sinistra tornano tutte valide insieme: il discriminante
e' `git rev-parse --is-shallow-repository`, non l'impressione.

### Il body della PR: `(ancora)` lo vogliono TUTTI E DUE

| repo | header obbligatori |
|---|---|
| `frontaliere-si-o-no` | `## Implementato` + `## Non implementato (ancora)` |
| `frontaliere-articles` | `## Implementato` + `## Non implementato (ancora)` |

**Questa riga diceva il falso fino al 2026-08-10** — sosteneva che il sito
volesse `## Non implementato` senza `(ancora)`, e ci sono cascati otto PR di
fila in una sola sessione. La verita' e' che i due gate del sito non sono
d'accordo fra loro:

- `pr-body-contract.yml` ha una regex che matcha **anche senza** `(ancora)`
  → il check `contract` passa verde;
- `scripts/lib/pr-body-sections-check.mjs` pretende `(ancora)`
  (`NON_IMPL_ANCORA_RE`, e un errore dedicato `missing-ancora`), e
  `AGENTS.md` del sito prescrive la stessa forma.

Quindi omettere `(ancora)` sul sito **non fallisce il gate**: torna come finding
del reviewer, cioe' un giro di review in piu' — che sul sito costa una `vitest`
da ~18 minuti. Usa `(ancora)` su entrambi i repo, sempre.

Trappola dell'estrazione, valida su entrambi: la sezione si chiude al **primo
heading di qualunque livello**, quindi un `###` subito sotto l'header la rende
vuota — bullet sostanziosi prima di qualunque sottosezione.

E dal 2026-08-10 (corpus #144) la sezione non e' piu' un elenco di scuse ma un
**piano di completamento**: ogni bullet vuole uno stato letterale
(`in questa PR` / `PR concatenata #N` / `blocked: <causa>`), oppure un esplicito
`per scelta`/`by construction`. Un bullet che dice solo «fuori scope» viene
bocciato.

### Il ciclo agentico e' condiviso: guarda il `mode` prima di correggere

`frontaliere-articles/scripts/ci/loop-sync-manifest.json` registra ~72 file del
ciclo con un `mode`, e **il mode decide DOVE si fa la correzione**:

| mode | dove |
|---|---|
| `identical` | **sul sito**, poi scende. Toccarlo sul corpus crea un `corpus-ahead` su un file dichiarato uguale |
| `adapted` | sul corpus va bene: e' gia' diverso per costruzione |
| `corpus-only` | sul corpus, nessun segnale |
| non nel manifest | nessun vincolo |

Il difetto del collision detector era **osservato sul corpus**, ma il file e'
`identical`: la fix e' dovuta andare sul sito (#5364) e scendere dopo — cosa che
`loop-drift-check` ha fatto da solo, aprendo la issue #41 che il fixer ha chiuso
con la PR #43.

**Il punto cieco**: il drift check confronta i file del manifest **uno per uno**.
Non vede l'assenza di un test da un lato, ne' i file che un file allineato
**nomina senza importarli**. `alert-pat-down.mjs` e' arrivato sul corpus
`identical` dichiarando in un commento che `gh-pat-expiry-monitor.yml` e'
«l'unico punto di chiusura» del suo alert — e quel workflow li' non esisteva:
la issue `priority:urgent` che apre non poteva essere chiusa da niente, e col
dedup sul titolo sarebbe restata accesa per sempre. Stessa forma di
`SiteShellContract`: un contratto che **non ha forma di import** non e' coperto
dai guard che seguono gli import, e passa con la CI verde.

A ogni `site-ahead` chiuso: *il file allineato ne nomina altri? esiste un test
da questo lato?*

## Lo stato orfano di una sessione morta

Capita di aprire una cartella e trovarci il residuo di una sessione finita male:
un worktree con un checkout vecchio, un index pieno di cancellazioni staged, un
branch mai pushato. La domanda «e' lavoro vero o e' spazzatura?» ha una risposta
**meccanica** che costa trenta secondi, e va data prima di qualunque altra cosa:

```bash
git diff --stat <base>...<head>          # quanti file, e in che direzione
gh api repos/<owner>/<repo>/pulls/<n>/files --paginate \
  -q '.[] | "\(.status)\t\(.additions)\t\(.deletions)\t\(.filename)"'
```

Il segnale che chiude la questione e' **`status: added` == 0**. Un albero che non
contiene un solo file che `main` non abbia gia' non puo' portare lavoro nuovo: al
massimo porta una versione *diversa* di qualcosa che esiste. Restano allora da
guardare solo i file con `additions > 0`, che sono pochi, e la domanda diventa
«questa versione e' piu' nuova o piu' vecchia di quella su main?». Se e' piu'
vecchia — e in un residuo lo e' sempre — non c'e' niente da recuperare.

E' andata cosi' con la PR #33 del corpus (2026-08-08): 291 file, 196 inserzioni,
19.521 cancellazioni, e **zero file aggiunti**. Le 196 inserzioni erano il doppio
push per locale gia' rimosso da #10, l'engine senza `ARTICLE_FOOTER_ROOT` (la
regressione `audit:footer-root-presence` 23 → 3608) e registri con `runCounter`
piu' basso. Le 250 rimozioni erano l'intero ciclo agentico e 150 articoli
pubblicati nel frattempo. Un orologio indietro di due giorni, non uno stato da
analizzare.

**Uno snapshot va in un tag, MAI in una PR.** Se i byte servono davvero, si
conservano server-side senza trasferire niente e senza tenere armato niente:

```bash
gh api repos/<owner>/<repo>/git/refs \
  -f ref='refs/tags/snapshot/<nome>' -f sha='<head-sha>'
```

Nessun workflow dei due repo ha trigger `tags:` (verificato), quindi un tag e'
inerte. Una PR no: e' una *richiesta di merge*, e usarla come archivio le fa fare
l'unica cosa che non deve fare. Concretamente, finche' #33 e' rimasta aperta i
suoi 22 file `.github/workflows/**` e 7 `scripts/lib/**` stavano nel grafo delle
collisioni, e nessuno degli strati che chiudono le PR ferme poteva toccarla:
`stale-pr-rescuer` salta le draft per scelta, e `recycle-stale-prs` agisce solo
su `stale-review`, che una draft non riceve mai. Sarebbe restata li' per sempre.

Le due falle sono state chiuse — `frontaliere-si-o-no#5364` (le draft escono dal
grafo delle collisioni) e `frontaliere-articles#37` (una draft ferma da >48h
prende `needs-human` e finisce nel digest giornaliero). Ma la regola resta la
regola: la decisione si prende subito, con il check sopra.

## Hook: sollevati nella root, perche' e' da li' che si apre la sessione

Claude Code carica `.claude/settings.json`; Codex carica `.codex/config.toml` e
`.codex/hooks.json` **dalla cartella in cui la sessione parte**, non dalle
sottocartelle. Aprendo da `~/Projects/frontaliere`, quello di
`frontaliere-si-o-no/` non viene letto: i suoi gate sarebbero stati muti, il che
e' peggio che non averli — un guard che sembra un guard senza esserlo.

Per questo la root li **ripete** in `.claude/settings.json` e
`.codex/hooks.json`, con i path che puntano dentro il repo del sito. I medesimi
script accettano i payload hook di entrambi gli agenti:

- **PreToolUse su Bash**: `scripts/ci/sibling-check-gate.mjs` e
  `scripts/ci/pr-body-check-gate.mjs`. Possono bloccare un comando; l'output e'
  feedback, non un errore da aggirare. Verificato il 2026-08-18 che dalla root
  si comportano come da dentro il repo: risolvono i propri path da
  `import.meta.url`, agiscono solo su `gh pr create`, e sono fail-safe (qualunque
  errore interno → exit 0, non bloccano). Un comando innocuo passa, un body senza
  header viene bloccato con exit 2, un body corretto passa.
- **SessionStart / SessionEnd**: potano i worktree mergiati e gli orfani.
- **PostToolUse su Bash**: registra le PR appena aperte nella watch list della
  sessione.
- **Stop**: non lascia terminare il turno finche' una PR aperta dalla sessione
  non ha raggiunto uno stato terminale; su errore di rete o auth degrada
  fail-open.
- **env**: gli `SKIP_*` dei collector lenti, `FAST_BUILD` e
  `NODE_OPTIONS=--max-old-space-size=12288`.

Il gate del PR body vale per **entrambi** i repo, non solo per il sito: i due
vogliono gli stessi header (vedi «Il body della PR»), quindi averlo attivo dalla
root e' un guadagno anche sul corpus.

**Se modifichi gli hook nel repo del sito, aggiornali anche nella root**: sono
copie, e nessuno le confronta. E' il prezzo di poter aprire la sessione dalla
root; il `cloud-session-secrets.sh` invece resta solo nel repo, perche' serve
alle sessioni cloud che partono da li' e in locale e' comunque un no-op.

**Dispatcher degli hook Bash (dal 2026-10-02).** Gli 8 hook PreToolUse e i 2
PostToolUse su Bash erano ciascuno un processo node con il suo `sh -c` (e,
per gli script del sito, `bin/site-hook` + `bin/site-hooks-refresh`): circa 30
processi per ogni comando di ogni agente, ~16.500 comandi al giorno sul Mac
host agenti. Ora entrambe le configurazioni chiamano `bin/hook-dispatch.mjs
pre-bash|post-bash`, che risolve gli script come facevano i comandi di prima
(il `MANIFEST` li elenca) e li esegue invariati in worker thread dello stesso
processo. Misurato: CPU per comando da 0,85 s a 0,41 s a carico basso, da
~2,6 s a ~0,45 s con la macchina satura.

Gli hook non sanno di girare in un worker, e tre dettagli lo rendono vero:
`readFileSync(0)`/`'/dev/stdin'` restituiscono il payload (con
`syncBuiltinESMExports`, anche per gli import nominati), `process.stdin` e'
uno stream col payload, e `process.argv[1]` e' lo script. Senza quest'ultimo
le guardie "se eseguito direttamente" di `github-api-policy` e
`pii-blocklist-policy` uscivano 0 in silenzio: un gate spento non da' segnali,
per questo `tests/hook-dispatch.test.mjs` confronta per ogni hook codice e
stderr in worker e in processo separato, sia con fixture sia con gli hook
reali (curl all'API, path letterale della blocklist, `gh run cancel`, `git log
--all -S`, `gh pr create` senza header). Un exit 2 di un hook non advisory
blocca con lo stderr di chi ha bloccato; gli stdout JSON si uniscono;
`pr-collision-precheck` resta advisory (`|| true`). Se il dispatcher stesso
fallisce, gli stessi hook girano come processi separati. Lo stamp di
`hooks-main` si legge una volta per comando e il refresh parte solo se e'
vecchio.

Nota: con la risoluzione storica `pr-collision-precheck` cerca lo script nel
checkout del sito, che sul Mac host e' sparse e non lo contiene, quindi li'
l'avviso non gira; il dispatcher riproduce la stessa risoluzione.

**Sync del checkout base.** Il `SessionStart` della root esegue
`sync-main-checkout.mjs` tramite `bin/site-hook` dal worktree `hooks-main` e
passa il path del checkout principale con
`FRONTALIERE_SYNC_MAIN_CHECKOUT_TARGET`. Lo script accetta solo un target dello
stesso repository che sia il checkout base, non un altro worktree, e lo
sincronizza solo se e' gia' su `main` e pulito. Un branch diverso o modifiche
locali restano intatti.

## Stato del mirror (aggiornato il 2026-08-05)

**I due mirror ora sono due, e si comportano in modo diverso** — e' la cosa da
sapere prima di toccare qualunque cosa qui:

| Cosa scende | Workflow | Trigger |
|---|---|---|
| `engine/` (+ `index.ts`, `articleSections.ts`) | `mirror-articles-engine.yml` | **automatico**: `push` sui path dell'engine + `schedule` 6h |
| `content/` | `mirror-articles-corpus.yml` | **manuale**, dispatch-only, in via di cancellazione (non prima del 2026-08-09) |

Il mirror dell'engine apre una **PR** sul corpus, non pusha sul suo `main`, e ha
una allowlist fail-closed sul diff staged: non puo' nominare `content/`, che era
la meta' distruttiva del vecchio mirror (`rm -rf content`). E' quello split a
renderlo automatizzabile.

**Perche' e' stato creato (2026-08-05).** Fino al cutover del 2026-08-02 il
corpus mirror era l'unico portatore del codice. Disabilitarlo — giustamente,
perche' il corpus ora *genera* il corpus e un `rm -rf content` lo cancellerebbe —
ha lasciato `engine/` senza via di discesa, **senza che niente lo dicesse**.
Nove commit hanno toccato l'engine, i quattro piu' recenti non sono mai
arrivati, e poiche' e' il corpus a rendere le pagine articolo, ogni articolo
pubblicato nel frattempo e' uscito dall'engine pre-fix. Si vedeva solo come
`audit:footer-root-presence` passato da 23 a 3608.

**La trappola da conoscere**: `tests/packages-articles-confinement.test.ts`
dimostra via AST che nulla sotto `packages/articles` importa fuori — ed e'
quello a rendere l'engine copiabile. Ma copre gli **import**, e
`SiteShellContract` **non ha forma di import**: spedire l'engine senza la sua
meta' `host/` da' `TypeError: <membro> is not a function` a render time, dietro
una CI verde. E' successo davvero: il corpus riportava 40/40 e parity 8/8 mentre lo
faceva, perche' `node --test` non importa TypeScript e leggeva l'engine come
testo. Ora c'e' un gate runtime che avvia il bootstrap vero (41 membri).
**Se tocchi il contratto, la meta' `host/` va spedita nello stesso giro.**

Su cio' che viene mirrorato i due lati erano **allineati** al 2026-08-04:
`content/` (14.748 file) e `engine/` (19 file), zero differenze byte a byte.

Il repo del corpus ha in piu' cio' che al sito non serve — `generator/`,
`scripts/`, `data/`, `host/`, `public/`, `services/`, il proprio README — e un
`package.json` che dichiara 7 dipendenze (`@huggingface/transformers`,
`firebase-admin`, `google-trends-api`, `jsdom`, `playwright`, `sharp`, `undici`)
che il package confinato del sito non ha, perche' servono a quelle cartelle li'.
Non e' drift: e' lo scaffolding del repo pubblicatore.

Ricontrolla con:

```bash
diff -rq frontaliere-si-o-no/packages/articles/content frontaliere-articles/content
diff -rq frontaliere-si-o-no/packages/articles/engine  frontaliere-articles/engine
```

## Stato macchina (rimisurata il 2026-08-18, laptop nuovo)

La tabella conserva la baseline misurata il 2026-08-18. Per le misure piu'
recenti di disco e manutenzione Git, vedi l'aggiornamento 2026-11-12 piu' sotto.

| | laptop vecchio (2026-08-05) | **qui** |
|---|---|---|
| disco libero | 1-9 GB, con punte a **0** che bloccavano il lavoro | **42 GB** su 460 (91% pieno) |
| clone del sito | shallow, 1 commit | **completo**, 94.023 commit |
| `.git` del sito | 21 GB, poi ~3 dopo repack | **15 GB** |
| working tree del sito | 3,9 GB | **~9 GB** (24 GB in tutto con `.git`) |
| `public/` + `data/` tracciati | 1,8 + 1,7 GB | **4,4 + 2,3 GB** |
| `node_modules` | 1,4 GB, presente | **1,7 GB, presente** |
| browser Playwright | **non scaricati** | **presenti** (chromium-1228 + headless shell) |

Quindi `npm run test:e2e` qui **puo' girare**, mentre sul laptop vecchio non poteva:
era una delle limitazioni piu' fastidiose e non c'e' piu'.

Resta vero che 42 GB liberi non sono molti quando il repo ne occupa 24: `df -h`
prima di qualunque operazione che scrive tanto, e nessun secondo clone del sito.

**I worktree vanno comunque creati sparse.** Non piu' perche' il disco e' agli
sgoccioli, ma perche' `public/` e `data/` sono **6,7 GB tracciati in git** che non
servono quasi mai: un checkout pieno per worktree li ricopia tutti.

Dal 2026-08-19 c'e' un comando solo, che fa tutto e **verifica** il risultato
invece di fidarsi (un `--no-checkout` che materializza l'albero pieno lo stesso
e' gia' successo, il 15-08, due volte):

```bash
frontaliere-si-o-no/scripts/dev/fast-worktree.sh <nome> [--add <path>]
```

Misurato: **214 MB / 6.978 file in 2 secondi**, contro 6,7 GB / 41.707 file.
I percorsi esclusi li legge da `scripts/ci/checkout-buckets.json`, la stessa
tabella che usano i workflow in CI — una sorgente di verita' sola.

A mano, se serve deviare dalla ricetta:

```bash
git worktree add --no-checkout .claude/worktrees/<nome> -b <branch> origin/main
cd .claude/worktrees/<nome>
printf '/*\n!/public/\n!/data/\n' | git sparse-checkout set --no-cone --stdin
git checkout
ln -s ../../../node_modules node_modules   # NON lanciare npm install
```

`--no-checkout` non e' facoltativo: senza, git scrive i 6,7 GB **prima** che tu
possa applicare la sparsita', e li hai gia' pagati.

Serve un file sotto `data/` o `public/`? Leggilo senza materializzare la
cartella: `git show HEAD:data/<file>`, oppure `git ls-tree -r --name-only HEAD
-- public/` per elencarla. Se ti serve davvero sul filesystem, materializza la
**sottocartella** (`git sparse-checkout add public/assets`), mai il path intero.

**Non disattivare lo sparse sul sito.** `git sparse-checkout disable`,
`git config [--worktree] core.sparseCheckout false` (anche `--unset`, e con
`--global`/`--system`) e `git -c core.sparseCheckout=false <comando>` sul clone
del sito o su un suo worktree materializzano circa 5,5 GiB di `public/` e `data/`.
Il 2026-11-15 il disco e' finito cosi': quattro worktree da 5,55 GiB creati tra
00:20 e 04:27Z, nati sparse con `fast-worktree.sh` e resi completi da una
sessione (`config.worktree` con `core.sparseCheckout=false`, `data/` e `public/`
comparsi 36 s dopo la creazione). `bin/agent-resource-guard.mjs` (hook pre-bash
caricato da `bin/hook-dispatch.mjs` per Claude e Codex) rifiuta queste forme e
nel messaggio indica le alternative: `git sparse-checkout add <path>`,
`git show origin/main:<path>`, `git ls-tree`. Il bersaglio si ricava come per un
comando reale: cwd, `cd` e `git -C <dir>` (path relativi compresi, e i worktree
del sito anche fuori dalla sua cartella); il corpus e il repo Reddit restano
liberi, un bersaglio non risolvibile non viene bloccato (il guard e' fail-open).
Override del proprietario: `FRONTALIERE_RESOURCE_GUARD_BYPASS=1` nell'ambiente
della sessione.

**OID e scansioni storiche nei cloni parziali.** Il guard pre-bash controlla i
comandi Git che leggono oggetti (`checkout`, `switch`, `reset`, `worktree add`,
`branch`, `merge`, `rebase`, `diff`, `log`, `show`, `cat-file` e gli altri
comandi di revisione) quando il repository dichiara un promisor o
`extensions.partialClone`. Se un argomento usa un OID completo SHA-1 (40
esadecimali) o SHA-256 (64) assente in locale, il comando viene bloccato prima
che Git possa fare il lazy fetch: su questo clone il costo misurato è circa
450 MB, cioè tutta la storia. Prima si esegue `git fetch origin
refs/pull/<N>/head` per la head di una PR oppure `git fetch origin <oid>`, poi
si ripete il comando. `fetch`, `push`, `ls-remote`, `clone`, `remote` e `config`
sono esclusi. Per la sonda il guard cerca un Git >= 2.44 nel `PATH` e nei path
di installazione comuni; se non lo trova lascia passare il comando senza
tentare `cat-file` con un Git vecchio.
I cloni completi non sono coinvolti. L'override del proprietario resta
`FRONTALIERE_RESOURCE_GUARD_BYPASS=1`.

Nei cloni parziali vengono bloccati anche `git log`/`whatchanged` con
`-p`/`--patch`/`-S`/`-G`/`--follow` e `git blame` senza limite: quei comandi
scaricano blob storici e li lasciano nei pack. Limita il blame con `-L`,
`-n`/`--max-count`, `--since`/`--after` o un range selettivo; limita il log con
`--max-count` o un range breve senza `-p`/`-S`/`-G`/`--follow`. Un OID costruito a
runtime, per esempio con `$(gh pr view … --json headRefOid -q …)`, non compare nel testo ricevuto dal guard e non è verificabile
prima dell'esecuzione: in quel caso la sentinella disco R2 segnala il pack e i
processi che lo hanno causato.

Con `--no-cone` si puo' re-includere **un singolo file**, non solo una
sottocartella — utile quando ne serve uno solo di quei 2,3 GB:

```bash
printf '/*\n!/public/\n!/data/\n/data/article-redirects.json\n' \
  | git sparse-checkout set --no-cone --stdin
```

Corollario da conoscere prima di scrivere un test: importare un build-plugin
tira dentro a module-scope ~12 file sotto `data/` e `public/assets/`. Quindi
**ogni test che importa un plugin e' rosso in worktree sparse e verde in CI**
(`tests/noindex-builders.test.ts` lo e' gia' oggi). Se devi testare un plugin
senza materializzare `data/`, scansiona il sorgente invece di importarlo.

Attenzione al corollario: dentro un worktree sparse `public/` e `data/`
**non esistono**, e l'assenza di un file li' dentro non e' la prova che il file
non sia nel repo. E' l'errore diagnostico piu' facile da fare qui.

`npm install` del sito e' gia' fatto (`node_modules` 1,7 GB, condiviso via
symlink dai worktree). npm ha bloccato 10 install script (`allow-scripts`), ma
esbuild, sharp e vite funzionano lo stesso: i binari arrivano dai pacchetti
opzionali per piattaforma.

Il corpus non ha `node_modules`: builda con `npx -y tsx@4`. Senza
`firebase-admin` installato, `load-rc-env.mjs` usa il percorso REST — funziona
ed e' previsto dal design.

Non clonare altri shard.

### Aggiornamento 2026-11-12: oggetti Git e manutenzione

Il clone completo del sito aveva 15.033 pack per 94,77 GiB. Dopo
`multi-pack-index expire` e la verifica del MIDX, il conteggio e' sceso a
12.668 pack e 76,84 GiB, con 17,9 GiB recuperati. Un repack unico e' stato
fermato al 5% quando la pressione memoria del kernel era al livello 2.

Il wrapper `bin/git-maintenance-wrapper` ora usa task espliciti: `commit-graph`
ogni ora, `loose-objects` ogni giorno, `pack-refs` ogni settimana e un batch
MIDX a ogni esecuzione con schedule `daily`. Il batch e' da 1 GiB di default e
si cambia per repo con `git -C frontaliere-si-o-no config
frontaliere.maintenance.midxBatchSize <N>k|m|g` (esempio `4g`): sono accettati
solo `<cifre><k|m|g>` minuscoli, non nulli e al massimo sei cifre (`0` chiederebbe
a Git un batch senza limite, il repack che il wrapper esiste per evitare); un
valore diverso viene registrato (`action=config_invalid`) e si usa 1g. Il
valore usato compare in `action=repack_attempt ... batch_size=<valore>`.
Cadenza: il laptop ha un LaunchAgent `daily` (ogni giorno). Un host che ha solo
il job `sunday` (il Mac agenti) consolidava un batch alla settimana, circa
1 GiB a fronte di 3-10 GiB di pack nuovi al giorno; ora
`bin/install-git-maintenance-wrapper` toglie a quel job il vincolo `Weekday` da
`StartCalendarInterval`, e il job gira ogni giorno alla stessa ora, sempre con
lo schedule `daily`. Una macchina con un job `daily`
separato (il laptop, o un host che ne ha uno) non cambia, quindi non fa due
batch al giorno; `--restore` rimette il plist salvato. Misurato il 2026-11-15: il
Mac agenti ha oggi anche un `ch.frontaliere.git-maintenance-daily.plist` creato
a mano il 13/11 (i LaunchAgent non sono tracciati nel repo), e la run del 15/11 e'
stata saltata per `low_disk` (10 GiB liberi, soglia 20): a quel punto il
collo di bottiglia non era la cadenza ma lo spazio. Dove supportato, `taskpolicy`
limita ogni processo a 2 GiB; su macOS 13 abbassa la priorita' e Git usa un pack
window da 256 MiB con un thread.
La manutenzione parte solo con almeno 20 GiB liberi e con pressione memoria
sotto 2 leggibile. Il repack
MIDX scrive solo i pack selezionati nel batch; la
soglia del batch puo' essere superata dal pack che porta il batch alla soglia.
`expire` elimina i pack sostituiti nello stesso tentativo, prima e dopo il
repack. Non viene usato il repack incrementale senza limite. Ogni esecuzione
`daily` registra il batch come pendente prima dei controlli di memoria e spazio:
se viene saltata, il primo giro orario o giornaliero che supera entrambe le
guardie lo riprova. I fallimenti
usano un backoff persistente di 1, 2, 4, 8, 16 e poi 24 ore; un lock kernel
`fcntl.flock` via Python serializza i quattro LaunchAgent e si libera anche
dopo un crash. Lo
stato e' in `~/Library/Logs/frontaliere/git-maintenance-state`, gli eventi nel
log `git-maintenance.log`.

`bin/workspace-autoupdate` riconcilia anche l'installazione locale del wrapper
con la versione tracciata su `main`: l'installer e' no-op quando file e
LaunchAgent sono gia' aggiornati, e ricarica i plist solo quando serve. Cosi'
un fast-forward del checkout root aggiorna il wrapper sia sul Mac principale
sia sul Mac remoto che esegue lo stesso autoupdater. `--restore` crea un opt-out
locale; una successiva invocazione manuale di `install` rimuove il marker.

Il wrapper usa un solo lock per il giro completo e applica le stesse guardie al
clone del sito e al corpus `frontaliere-articles`, quando quest'ultimo esiste
ed e' un repository Git. Se `FRONTALIERE_ARTICLES_REPO` manca, deriva il
percorso del corpus da `FRONTALIERE_SITE_REPO` o dalla root del workspace.
Stato di backoff e batch pendente sono separati per repository, cosi' un
tentativo sul corpus non sovrascrive quello del sito.

Per distribuire il wrapper senza modificare il checkout principale, esegui
`bin/install-git-maintenance-wrapper` dalla root del workspace; salva una copia
dei LaunchAgent esistenti, aggiorna quelli custom (compreso l'eventuale job
domenicale locale), imposta l'intero `ProgramArguments` a wrapper piu' schedule
letto dal plist originale, imposta `maintenance.strategy=none` nel clone del
sito e rimuove le registrazioni globali del sito e del corpus coperti dal
wrapper. I valori globali originali di entrambi i repository sono salvati e
`--restore` li ripristina; un percorso del corpus che non e' un repository Git
resta nella manutenzione standard di Git. Sostituire l'intero array
evita di lasciare il vecchio percorso dello script come argomento, che il
wrapper interpreta come schedule non valido. Le attivita' esplicite del wrapper
restano abilitate. `bin/install-git-maintenance-wrapper --restore` ripristina i
plist originali, le configurazioni Git, lo shim e le righe Mole aggiunte, poi
ferma il riallineamento automatico su quella macchina.

#### Aggiornamento 2026-11-19: recupero spazio, stato e throttle dei fetch

Ogni schedule (`hourly`, `daily`, `weekly`) prova prima il recupero spazio
separato: `multi-pack-index expire`, `write`, `expire`, in quest'ordine. Parte
con pressione memoria sotto il livello 4 e almeno 1 GiB libero. Questa fase
aggiorna il MIDX ed elimina i pack che non contengono copie uniche degli
oggetti indicizzati; non esegue repack. Se pressione o spazio non bastano, il
log riporta `action=skip step=space_recovery reason=...`.

Il consolidamento e le attivita' schedule restano protetti da almeno 5 GiB
liberi. A pressione 0-1 usano il batch configurato; a pressione 2 partono solo
se `taskpolicy -m` e' disponibile, con cap e batch massimo di 512 MiB. A
pressione 3 o superiore il consolidamento viene saltato. La decisione compare
nel log come `action=consolidation_decision` oppure
`action=skip step=consolidation`. Il wrapper imposta `GIT_NO_LAZY_FETCH=1` per
non trasformare la manutenzione del clone parziale in fetch.

Il wrapper sceglie Git almeno 2.44 nell'ordine `$FRONTALIERE_GIT_BIN`, il Git
locale con versione piu' alta sotto `~/.local/git-*/bin/git`,
`/opt/homebrew/bin/git`, `/usr/local/bin/git`, `/usr/bin/git`. Se non trova una
versione moderna usa la migliore disponibile e registra
`git_version_below_2_44`. Non richiama `~/.local/bin/git`, per evitare di
rientrare nello shim.

Lo stato del sito e' `git-maintenance-state`; quello del corpus e'
`git-maintenance-state.articles`. Il lock unico e il file health vivono in
`~/.local/state/frontaliere/`; log e stdout/stderr dei LaunchAgent restano in
`~/Library/Logs/frontaliere/`. Al primo avvio il vecchio
`git-maintenance-state` e il suo marker pendente vengono migrati. Il file
`git-maintenance-health` viene sostituito atomicamente a fine run e contiene
almeno queste righe `chiave=valore`:

```text
updated_epoch=<epoch>
repo=<percorso>
last_space_recovery_epoch=<epoch o 0>
last_consolidation_epoch=<epoch o 0>
last_skip_step=<step o vuoto>
last_skip_reason=<causa o vuoto>
pack_count=<numero>
pack_bytes=<byte>
git_version=<versione>
health_since_epoch=<prima creazione health>
articles_updated_epoch=<epoch>
articles_repo=<percorso>
articles_last_space_recovery_epoch=<epoch o 0>
articles_last_consolidation_epoch=<epoch o 0>
articles_health_since_epoch=<prima gestione del corpus>
articles_last_skip_step=<step o vuoto>
articles_last_skip_reason=<causa o vuoto>
articles_pack_count=<numero>
articles_pack_bytes=<byte>
articles_git_version=<versione>
```

Le chiavi del sito restano invariate per i consumer esistenti. `health_since_epoch`
e `articles_health_since_epoch` restano stabili: se una consolidazione non e'
mai riuscita (`last_consolidation_epoch=0`), la sentinella aspetta che la
rispettiva health abbia piu' di 72 ore prima di allarmare; se una consolidazione
era riuscita, usa invece l'eta' del suo ultimo successo.

L'installer aggiunge il LaunchAgent orario solo se non trova gia' un job
Frontaliere con schedule `hourly`; mantiene la configurazione giornaliera e
settimanale presente. Sul sito e sul corpus, se esistono, imposta
`splitIndex.sharedIndexExpire=1.day.ago` e
`frontaliere.fetchThrottleSeconds=30`. Solo sul clone completo del sito
(nessun remote promisor) imposta anche `fetch.unpackLimit=2000` e
`transfer.unpackLimit=2000`. Se Mole e' installato, aggiunge in modo
idempotente alla whitelist `~/Library/Logs/frontaliere` e
`~/.local/state/frontaliere`.

L'installer copia `bin/git-shim` in `~/.local/bin/git`. Lo shim usa lo stesso
ordine di selezione Git del wrapper. Con `frontaliere.fetchThrottleSeconds >
0`, salta solo i fetch esatti di `origin/main` con refspec `main`,
`refs/heads/main:refs/remotes/origin/main` o la forma con `+`, inclusi gli
switch ammessi `-q`/`--quiet`, `--no-tags`, `--prune`/`-p` e un eventuale `-C`
iniziale. Se il ref remoto o il suo reflog e' piu' recente della finestra, il
fetch termina senza rete; senza quiet stampa la decisione su stderr. Un lock
`mkdir` nel Git common dir serializza i fetch in corso. Gli altri argomenti,
inclusi `--depth`, `--unshallow` e `--refetch`, passano al Git reale senza
throttle. `FRONTALIERE_FETCH_THROTTLE=0` disattiva il throttle. In un clone
parziale (`remote.*.promisor` vero o `extensions.partialclone`) lo shim aggiunge
`--no-thin` subito dopo `push`, anche dopo `-C`/`-c`. Il thin pack fa
prefetchare a `pack-objects` le basi delta lato server mancanti, e il fetch
promisor con negoziazione `noop` riscaricava centinaia di MB di storia: 825 MB
per un push di due file sul Mac agenti, il 2026-11-24. Un `--thin` esplicito
più avanti nella riga vince. Il prezzo è un pack senza delta verso oggetti
che il server ha già: un file grande modificato viaggia intero (4 MB con una
riga in più: 392 B con il thin pack, 3 MB senza), molto meno del download della
storia. `git push --help` resta com'è, e le forme `--git-dir=` e gli alias
passano senza modifiche. `FRONTALIERE_PUSH_NO_THIN=0` disattiva l'aggiunta.
Se esisteva uno
shim non gestito viene conservato in `~/.local/bin/git.pre-frontaliere`;
`--restore` ripristina anche quello e rimuove solo le configurazioni e le righe
che l'installer aveva aggiunto.

## Leak kernel da script annidati (macOS 26.x)

**Sintomo.** Memoria wired che cresce e non scende piu': il 2026-09-24 erano
13 GB wired, swap quasi pieno e macchina in thrashing, senza nessun processo
con RSS grande.

**Zona.** `data_shared.kalloc.1024` fino a macOS 26.3 (su questo Mac, 26.2
build 25C56), `data.kalloc.1024` da 26.4. Un elemento = ~1 KiB wired.

**Meccanismo.** Un processo che discende, anche via fork o exec, da uno script
`#!` ed esegue un altro script `#!` fa perdere al kernel ~1 KiB a ogni exec
(Photon, 2026-08-07; anthropics/claude-code#66020; kubernetes/kubectl#1798).
Il caso del 2026-09-24: tre loop bash orfani di un test hanno eseguito uno stub
`#!` ~36 volte al secondo per 3,4 giorni, cioe' 10,9 milioni di elementi
(10,6 GB). Il gocciolio normale della macchina e' ~32 MB/giorno.

**Misura** (niente root: le colonne size valgono 0K, la 7a "cur inuse" no):

```bash
zprint | awk '$1=="data_shared.kalloc.1024"{print $7}'
```

**Sentinella.** `bin/kernel-leak-watch`, avviata ogni 15 minuti da
`config/launchd/ch.frontaliere.kernel-leak-watch.plist` come
`/bin/bash <path>` (cosi' non discende da un `#!` e non alimenta il leak). Scrive
una riga per giro in `~/Library/Logs/frontaliere/kernel-leak-watch.tsv`; se il
tasso supera 100.000 elementi/h o il totale 3.000.000, scrive
`kernel-leak-watch.alert` nella stessa cartella con i sospetti (shell orfane
con ppid 1 da almeno 30 minuti; padri con piu' PID nuovi in 5 secondi) e manda
una notifica macOS al massimo ogni 6 ore. Non uccide processi.

**Rimedio.** Fermare il loop blocca la crescita ma non restituisce niente:
**solo il reboot libera la memoria**. Il bug risulta corretto in macOS 27.0
secondo segnalazioni di utenti, non da note di rilascio Apple.

## Processi orfani e sentinella del disco

**Misura iniziale, 19/11/2026 (Mac agenti).** Dopo sessioni terminate senza
`SessionEnd` erano rimasti 67 `app-server-broker.mjs serve` con PPID 1, fino a
44 giorni, insieme ai rispettivi `codex app-server` e ai figli MCP: circa 35
GiB di memoria e swap pieno (24/24 GiB). Chiudere i broker inattivi ha portato
lo spazio libero da 17 a 41 GiB. C'erano anche 40 `git fsmonitor--daemon`
orfani, fino a 36 giorni, e tre `tmp_pack_*` nel repo root per 5,1 GiB.

La verifica read-only del 19/11 ha trovato quattro broker del Mac agenti con
PPID 1, età oltre due ore e quattro socket Unix ciascuno. Due campioni a 31
secondi hanno mantenuto gli stessi PID e conteggi; `lsof` ha mostrato tre
socket collegati interni e un listener, senza socket aggiunti dai client. Su
Git 2.56, in un repository temporaneo, `git status` ha riavviato il daemon
fsmonitor dopo uno stop controllato. Il reaper quindi protegge processi con un
padre vivo o di un altro utente, e non agisce sul proprio albero.

**Reaper.** `bin/agent-orphan-reaper` è dry-run senza argomenti; stampa il
conteggio e registra una riga JSON per azione in
`~/Library/Logs/frontaliere/agent-orphan-reaper.log`. `--apply` abilita le
azioni. Un broker deve avere PPID 1, età di almeno due ore e non più di quattro
socket Unix in due campioni separati da almeno 30 secondi; riceve SIGTERM e,
dopo 15 secondi, SIGKILL se il broker o un discendente è ancora vivo. MCP e
`codex app-server` sono candidati quando restano orfani almeno due ore.
`git fsmonitor--daemon` è candidato con PPID 1 se ha almeno 24 ore o se la
directory di lavoro non esiste più. Nei repository root, sito, corpus e Reddit
vengono rimossi solo `tmp_pack_*` e `tmp_idx_*` più vecchi di sei ore che
`lsof` conferma non aperti. In `~/.codex/packages/standalone/releases` e
`~/.codex/packages/app-server-daemon/releases`, il reaper segnala in dry-run e
rimuove con `--apply` le release versionate che non sono `current`, non sono
nel comando di un processo vivo dell'utente e non rientrano nelle due versioni
più recenti. Ogni rimozione viene registrata nel log. Il marker
`~/.local/state/frontaliere/agent-orphan-reaper.disabled` sospende il reaper.

```bash
bin/agent-orphan-reaper                 # solo misura e dry-run
bin/agent-orphan-reaper --apply         # azioni manuali esplicite
mkdir -p ~/.local/state/frontaliere && touch ~/.local/state/frontaliere/agent-orphan-reaper.disabled
rm ~/.local/state/frontaliere/agent-orphan-reaper.disabled
```

**Sentinella.** `bin/disk-sentinel` aggiunge ogni 15 minuti una riga TSV in
`~/Library/Logs/frontaliere/disk-sentinel.tsv`: spazio disponibile sul volume
dati, swap usato/totale, pressione memoria stimata da `memory_pressure`, pack
del sito, mtime del multi-pack-index e campi presenti in
`~/.local/state/frontaliere/git-maintenance-health`. Le misure non usano `du`.
Il TSV include anche i campi health prefissati `articles_` del corpus.
`disk-sentinel.alert` conserva l'ultimo report con notifiche macOS, al massimo
una ogni sei ore per tipo: meno di 10 GiB liberi, swap oltre il 75%, un nuovo
pack promisor con una sola riga `<oid> <oid>` il cui primo oggetto è un commit,
recupero spazio R1 più vecchio di sei ore o consolidazione più vecchia di 72
ore. Per la consolidazione usa l'ultimo successo; se vale zero, attende che la
health del sito o del corpus abbia più di 72 ore. Per il pack lazy-fetch l'alert include OID, messaggio del commit e la
catena dei processi `git`, `codex` e `claude` dello stesso utente. La discovery
sceglie il Git più recente trovato nel PATH o nelle installazioni utente; per
classificare il pack deve essere almeno 2.44.

Entrambi i LaunchAgent girano ogni 15 minuti con `ProcessType=Background`, I/O
a bassa priorità e `Nice 10`. `bin/workspace-autoupdate run` riconcilia i plist
quando il checkout root è allineato a `origin/main`; se il Mac non ha ancora
l'autoupdate, installali e caricali con:

```bash
bin/workspace-autoupdate install
launchctl print "gui/$(id -u)/ch.frontaliere.agent-orphan-reaper"
launchctl print "gui/$(id -u)/ch.frontaliere.disk-sentinel"
```

I test dei due strumenti usano processi, `lsof`, Git, `osascript` e `launchctl`
finti e girano anche su Linux.

## Host agenti remoto (MacBook Pro 2017, macOS 13)

Dal 2026-10-02 un secondo Mac, `MacBookPro14,1` (i5-7360U: **2 core fisici**,
4 thread; 16 GB; macOS 13.7.8, l'ultimo che supporta), serve solo a eseguire
Claude Code e Codex lanciati da remoto via Tailscale + SSH. Il leak kernel
della sezione precedente e' di macOS 26 e qui non si applica.

Misurato il 2026-10-02 con gli agenti al lavoro: load average 50-73, CPU 45%
user + 33% sys, limite termico `CPU_Speed_Limit` 80-83%, 2,5 GB di swap. Il
carico viene dagli agenti stessi (60 processi `git`, un `tsc --noEmit` da
4,6 GB e 15 minuti, l'app-server Codex da 4 GB), non dall'OS: l'I/O del disco
era 3-8 MB/s. Fuori dagli agenti consumano `fseventsd` (~14%, churn dei
worktree), `kernel_task` (gestione termica), `trustd` (TLS delle chiamate
degli agenti), `mds` (Spotlight) e XProtect.

**Tuning.** `bin/agent-host-tune status|apply|revert` (voci utente, senza sudo)
e `sudo bin/agent-host-tune apply-system|revert-system`; `--dry-run` mostra i
comandi. Ogni apply registra il valore precedente e il revert ripristina
quello, non un default.

- Utente: 60 servizi Apple del dominio `gui/<uid>` disattivati (Foto, Siri,
  suggerimenti, pubblicita', Screen Time, Musica/News/Meteo/Giochi/Mail, App
  Store, sincronizzazioni Safari); App Nap spento; movimento e trasparenza
  ridotti; Handoff, ricevitore AirPlay e suggerimenti di ricerca spenti; i
  plist `org.git-scm.git.*` di `git maintenance` con `ProcessType=Background`,
  `LowPriorityIO`, `Nice 10`.
- Sistema: `pmset -c sleep 0 disksleep 0 displaysleep 1 powernap 0`,
  `proximitywake 0`; Spotlight spento (`mdutil -a -i off`); niente
  download/installazione automatica di macOS (ConfigData e Critical restano);
  Bluetooth spento. L'ibernazione resta attiva.

SIP rifiuta il `bootout` dei servizi Apple (`Boot-out failed: 150`): il
`disable` vale dal prossimo login, e intanto `apply` ferma i processi gia'
avviati (PID letto da launchd per quell'etichetta; SIGTERM, poi SIGKILL a chi
lo ignora, come `tipsd`). `ScreenTimeAgent` e `UsageTrackingAgent` rifiutano
anche il SIGKILL del proprio utente (`operation not permitted`). Finche' la
sessione grafica non riparte una decina viene rilanciata su richiesta entro
pochi minuti: rieseguire `apply` li ferma di nuovo. Primo giro: 37 processi
fermati, RSS dei servizi in lista da 406 a 196 MB.

Restano accesi di proposito iCloud/CloudKit e account (portachiavi), Dov'e',
`corespotlightd`, `contactsd`, ReportCrash. `kern.maxvnodes` (263.168) e'
pieno ma ricicla poco a riposo: alzarlo costerebbe memoria wired su una
macchina che gia' va in swap, quindi non e' toccato. `kern.maxproc*` e
`kern.maxfiles` hanno margine ampio (~370 processi su 2.784 per utente).

**FileVault e riavvii.** Con FileVault su un Mac Intel, dopo qualunque
riavvio non pianificato (crash, batteria esaurita) il disco resta cifrato alla
schermata di sblocco senza rete: da remoto non si sblocca. Il 2026-10-02 il
proprietario ha scelto di spegnere FileVault e attivare il login automatico,
accettando il rischio: chi ha accesso fisico al Mac legge il disco, compresa
la chiave del service account con poteri da owner. Procedura (password del
proprietario): `sudo fdesetup disable`, attesa di `FileVault is Off` in
`fdesetup status` (decifratura in background, ore), poi
`sudo sysadminctl -autologin set -userName <utente>` oppure Impostazioni di
Sistema → Utenti e gruppi → Login automatico. Finche' FileVault e' attivo,
per un riavvio da remoto si usa `sudo fdesetup authrestart`.
`apply-system` spegne comunque l'installazione automatica di macOS, e la
batteria fa da gruppo di continuita' (`pmset` qui non offre `autorestart`).
`tailscaled` (`com.tailscale.tailscaled`) e `sshd` sono demoni di sistema e
tornano senza login; i launch agent utente (coordinatore GitHub, webhook,
`remote-awake`, `workspace-autoupdate`) partono con la sessione grafica, che
col login automatico si apre da sola. Dopo un riavvio controlla
`stat -f %Su /dev/console`: se non e' l'utente, entri con Condivisione schermo
(porta 5900, gia' attiva) attraverso Tailscale.

**Webhook GitHub.** GitHub consegna ogni webhook a un solo URL, e il tunnel
di `gh-default.frontaliereticino.ch` finisce sul Mac principale (il receiver
`gh-nanako`, porta 18788, e' dismesso dal 2026-12-05).
Fino al 2026-10-05 i coordinatori di questo Mac avevano `webhookEvents: 0` e
vedevano PR e run solo con la riconciliazione periodica (verificato: una POST
all'URL pubblico non arrivava al receiver locale). Dal 2026-10-05 questo Mac ha
un proprio tunnel, il launch agent `com.cloudflare.cloudflared`
(`launchctl print gui/$(id -u)/com.cloudflare.cloudflared`), con
`https://gh-default-agenti.frontaliereticino.ch/github/webhook` -> 18787
(registrato come webhook separato, con gli stessi eventi e lo stesso secret, su
`frontaliere-si-o-no`, `frontaliere-workspace` e `frontaliere-articles`).
**Stato al 2026-12-05:** quel nome non si risolve piu' in DNS, nessun repo ha piu'
quel webhook e il Mac host agenti non risponde via SSH: finche' non si ricrea
tunnel e webhook, i coordinatori di questo Mac attendono solo con la
riconciliazione periodica. Il webhook del corpus consolato punta all'URL del Mac
principale (`gh-default`). Non reinstallare `cloudflared` e non toccarne il token. I receiver
ascoltano anche sull'IP Tailscale (`--extra-host`, nel plist
`~/Library/LaunchAgents/ch.frontaliere.github-webhook-<identita'>.plist`), cosi'
un altro Mac puo' inoltrare con `--relay`. Dopo una modifica del plist:
`launchctl bootout gui/$(id -u)/<label>` e `launchctl bootstrap gui/$(id -u)
<plist>`. Verifica: `webhookEvents` in `bin/gh-frontaliere status --full`
cresce e `webhookSignatureFailures` resta fermo; le consegne arrivate due volte
(direttamente e inoltrate) finiscono in `webhookDuplicates`.

**Aggiornamento automatico.** `bin/workspace-autoupdate install` carica il
launch agent `ch.frontaliere.workspace-autoupdate` (ogni 15 minuti, a priorita'
background): `fetch` di `main`, fast-forward del checkout root solo su `main` e
solo se git non deve toccare modifiche locali, e `github-coordinator-release
deploy` solo se sono cambiati `bin/` o `config/` rispetto alla release attiva.
La versione del wrapper Git si riallinea nello stesso giro, ma solo se checkout
e script corrispondono a `origin/main`. Un deploy rifiutato (coordinator
occupato oltre 180 s) si ritenta al giro dopo.
Log in `~/Library/Logs/frontaliere/workspace-autoupdate.log`; `status` mostra
le ultime righe. Il plist si genera alla `install` con HOME e workspace della
macchina, per questo non sta in `config/launchd/`.

**Prima esecuzione di un eseguibile nuovo.** macOS (Gatekeeper/XProtect)
analizza ogni eseguibile alla prima esecuzione. I test degli agenti creano
continuamente binari finti in cartelle temporanee (es. un `gh` finto sotto
`/var/folders/.../T/`), e ognuno e' un file mai visto: il 2026-10-02, dopo
`apply-system`, `XprotectService` restava al 50-98% di un thread (~29 s di CPU
al minuto) e la prima esecuzione di uno script appena creato costava in
mediana **3,3 s** (max 6,3 s) contro 11,5 ms della seconda. E' il costo
nascosto piu' grosso della macchina: rallenta ogni suite che genera stub.

Il rimedio e' l'esenzione Strumenti per sviluppatori, concedibile solo dalla
GUI (Condivisione schermo via Tailscale): Impostazioni di Sistema → Privacy e
sicurezza → Strumenti per sviluppatori (il pannello compare dopo `spctl
developer-mode enable-terminal`, gia' eseguito), `+`, Cmd+Shift+G,
`/usr/libexec/sshd-keygen-wrapper` (il processo responsabile delle sessioni
SSH, lo stesso dell'Accesso completo al disco per SSH), attivarlo. Compromesso:
cio' che le sessioni SSH eseguono non passa piu' dal controllo
Gatekeeper/XProtect alla prima esecuzione. Verifica, da una sessione SSH
nuova: il primo `time` deve scendere verso il secondo.

```bash
d=$(mktemp -d); for i in 1 2 3 4 5; do printf '#!/bin/sh\n' >"$d/s$i"; chmod +x "$d/s$i"; done
time (for i in 1 2 3 4 5; do "$d/s$i"; done); time (for i in 1 2 3 4 5; do "$d/s$i"; done)
```

**Git del sito su questo Mac: clone parziale, pack e manutenzione.** Qui il
sito e' un clone `blob:none` (partial), non completo come sul laptop
principale. `git show origin/main:<file>` funziona senza rete (al tip di
`main` mancavano 11 blob in tutto l'albero), ma ogni `git fetch` crea un pack
promisor: il 2026-10-02 erano 2.753 pack nati in meno di 20 ore, con 1-2,5
GB/h di crescita nelle ore di lavoro. Il prefetch orario di `git maintenance`
scarica tutti i branch degli agenti, tiene il lock ~15 minuti e impediva il
consolidamento giornaliero: e' spento sul sito con
`git config maintenance.prefetch.enabled false` (si riattiva con `--unset`).
Un `git maintenance run --task=incremental-repack` manuale (30 minuti, 2,3 GB
di picco, a nice 10) ha portato i pack a 1.887 e il multi-pack-index a
giorno: `cat-file` di un tree da 163 a 38 ms, `log -1 -- <path>` da 438 a
128 ms, `merge-base` da 229 a 160 ms.

### Compattare lo store Git parziale del sito

Misure del 2026-11-19: sul Mac agenti il clone `blob:none` aveva 4.558 pack
per 74,4 GiB. In due pack da circa 20 GiB, un campione di un oggetto ogni
1.000 ha trovato circa il 95% del peso nei blob, soprattutto versioni storiche
di JSON in `data/` e `public/`; commit e tree della storia completa pesano
circa 0,45 GiB. Tenendo commit, tree e blob ancora necessari solo ai ref e agli
indici locali, lo store atteso è circa 1-2 GiB. Sul Mac principale il clone è
completo, con 89 GiB di pack e 3,5 GiB liberi; la conversione è necessaria
perché quello store continua a crescere con la storia.

`bin/git-partial-compact` richiede Git >= 2.44 e scopre l'eseguibile disponibile
invece di assumere che `/usr/bin/git` sia abbastanza nuovo. Senza `--apply`
stampa byte e numero dei pack, ref locali, oggetti e commit/blob locali stimati,
spazio richiesto e libero e il piano senza modificare il repository. La stima dello
spazio usa le dimensioni non compresse degli oggetti più un margine, quindi è
conservativa.

L'insieme viene enumerato all'inizio da tutti i ref, dagli HEAD e reflog di ogni
worktree e dai reflog delle ref (incluso `refs/stash`). Un pack promisor conserva
tutti i commit, tree e tag raggiungibili, scritto con `--revs --filter=blob:none
--missing=allow-any` e lazy fetch disabilitato. Un pack normale conserva i blob
raggiungibili solo dai commit non raggiungibili da
`refs/remotes/<promisor>/*` e i blob non `skip-worktree` degli indici di ogni
worktree. I blob già assenti e le loose objects non vengono scritti né rimossi.

Prima di scrivere, il comando acquisisce il lock kernel `flock` condiviso con
la manutenzione e rifiuta operazioni Git in corso, `gc.pid`, lock MIDX/commit-
graph occupati o spazio insufficiente. Per compatibilità con il wrapper già
installato acquisisce sia `${FRONTALIERE_MAINTENANCE_LOCK:-
~/.local/state/frontaliere/git-maintenance.lock}` sia il suo fallback attuale
`~/Library/Logs/frontaliere/git-maintenance.lock`. I nuovi pack vengono creati
prima di spostare i pack presenti all'avvio e i file MIDX nella quarantena
`objects/pack/pack-quarantine-<epoch>`. Poi riscrive MIDX e commit-graph e
verifica ref, commit/tree raggiungibili, oggetti dei commit solo locali e lo
status porcelain esatto di ogni worktree, tutto con lazy fetch spento. Un errore
di verifica ripristina i pack e la configurazione della conversione, riscrive
MIDX e termina con errore. La quarantena si elimina dopo la verifica, salvo
`--keep-quarantine`.

Sul Mac agenti, prima controlla il piano e poi applica:

```bash
bin/git-partial-compact --repo frontaliere-si-o-no --json
bin/git-partial-compact --repo frontaliere-si-o-no --apply
```

Sul Mac principale il repository completo va prima reso sparse, escludendo
`public/` e `data/` non necessari nel checkout principale: l'indice pieno può
richiedere diversi GiB di blob locali e il comando rifiuta l'apply se lo spazio
stimato non entra. Poi controlla la conversione e applicala:

```bash
bin/git-partial-compact --repo frontaliere-si-o-no --convert --json
bin/git-partial-compact --repo frontaliere-si-o-no --convert --apply
```

`--if-needed` fa il lavoro solo in un clone parziale con pack attivi maggiori
di `max(10 GiB, 4 × byte_after dell'ultima compattazione riuscita)`. Il plist
`config/launchd/ch.frontaliere.git-partial-compact.plist` esegue
`--apply --if-needed` ogni giorno alle 05:30 (dal 2026-11-24; prima la
domenica), come processo Background con `LowPriorityIO` e `Nice 10`: il
controllo è giornaliero e la soglia sopra decide se la run compatta davvero.
`bin/git-partial-compact install` e `uninstall` scrivono o rimuovono
idempotentemente il plist senza invocare `launchctl`; `bin/workspace-autoupdate`
lo installa e lo ricarica quando il plist cambia.

Log e ultimo riepilogo sono rispettivamente
`~/Library/Logs/frontaliere/git-partial-compact.log` e
`~/.local/state/frontaliere/git-partial-compact-last` (`epoch`, byte e pack
prima/dopo, esito). Oggetti irraggiungibili da ref, reflog e HEAD di worktree,
inclusi commit “fantasma” senza riferimenti, non fanno parte dell'insieme e
possono essere eliminati quando la quarantena viene rimossa.

**Esenzione Strumenti per sviluppatori: Claude e Codex.** L'esenzione su
`/usr/libexec/sshd-keygen-wrapper` copre solo i processi attribuiti alla
sessione SSH (Claude). L'app-server di Codex e' responsabile di se stesso e
lancia ogni comando rinunciando alla responsabilita' (`zsh`, `git`, `node`
risultano responsabili di se stessi), quindi servono anche `/bin/zsh`,
`/bin/bash`, `/bin/sh`, `~/.local/node/bin/node` e
`~/.local/git-2.56.0/bin/git` nello stesso pannello (fatto il 2026-10-02).
Misurato sulla prima esecuzione di uno script nuovo: Claude da 3.324 a 12 ms,
Codex da 6.819 a 15 ms; `XprotectService` da ~29 s di CPU al minuto a ~2,4.
Per vedere a chi macOS attribuisce un processo, senza root:

```bash
python3 -c 'import ctypes,sys; f=ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid; print(f(int(sys.argv[1])))' <pid>
```

Per riprodurre un comando "come Codex" (figlio con responsabilita'
rinunciata) si usa `posix_spawn` con `responsibility_spawnattrs_setdisclaim`.
XProtect per intero non si spegne da remoto: richiede di disattivare SIP dalla
Recovery, con accesso fisico.

**Concorrenza.** I comandi pesanti passano uno alla volta dal lease del guard
(con coda FIFO e liveness dal 2026-10-02), quindi il default di vitest (thread
logici meno uno, 3 qui) va bene. `npm run build` chiede 18 GB di heap e su 16
GB non e' praticabile: le build passano dalla CI. Dal 2026-11-12 il progetto
imposta `max_concurrent_threads_per_session = 2` per questo workspace; il valore
personale in `~/.codex/config.toml` resta indipendente per gli altri repo. La
configurazione di progetto ha precedenza quando il workspace e' trusted. Questo
limite riguarda gli agenti spawned e non il thread principale.

**Calore.** Il limite termico all'80% costa piu' di qualunque servizio:
coperchio aperto (la ventilazione passa dalla cerniera, e a coperchio chiuso
senza monitor esterno il Mac dorme comunque), display spento, base rialzata.
Con il Mac sollevato e aperto (2026-10-02) `CPU_Speed_Limit` e' tornato a 100
(prima 80-91). Batteria a 586 cicli, condizione Normal.

## Aggiungere un terzo repo qui dentro

Procedura spostata nella skill `add-repo-workspace` (`.claude/skills/add-repo-workspace/SKILL.md`),
invocata su richiesta invece di restare sempre in contesto.

## Ricreare l'account del corpus

Backup giornaliero (`bin/corpus-account-backup`) e ricreazione su un owner nuovo
(`bin/corpus-account-bootstrap`): runbook in `.agents/references/corpus-account-recreation.md`.
