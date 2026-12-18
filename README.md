# Workspace frontaliereticino.ch

La root da cui si apre la sessione di lavoro sul progetto:

- [`frontaliere-si-o-no`](https://github.com/valerielinc-ops/frontaliere-si-o-no) — il sito, la SPA, l'engine degli articoli e il codice dei crawler
- il corpus degli articoli — dal 2026-12-15 non è più su GitHub: è un bundle git su Google Cloud Storage (`gs://frontaliere-ticino-corpus`) e gira su Cloud Run nel progetto GCP `frontaliere-ticino`

Qui non c'e' codice applicativo. C'e' **cio' che vale per tutto il progetto** e che
altrimenti non starebbe da nessuna parte: `CLAUDE.md` con il funzionamento del
sistema, gli agenti, gli script condivisi e lo stato delle sessioni lunghe.

I repo **non** sono sottomoduli: si clonano dentro questa cartella e restano
indipendenti, con i loro branch e le loro PR.

```bash
git clone https://github.com/valerielinc-ops/frontaliere-workspace.git frontaliere
cd frontaliere
git clone https://github.com/valerielinc-ops/frontaliere-si-o-no.git
```

Il corpus si clona da GCS con le credenziali del service account: procedura in
`.agents/references/workspace-operational-details.md`, sezione «Corpus e crawler
su GCP».

**Parti da [`CLAUDE.md`](CLAUDE.md).** Nessun segreto sta qui dentro: vivono in
Firebase Remote Config e arrivano nell'ambiente con `source bin/rc-env.sh`.
