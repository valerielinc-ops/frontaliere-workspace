---
name: verify
description: Verificare davvero una modifica al repo root del workspace frontaliere, eseguendola come la incontra un agente. Copre hook e guardie Bash, controllo di fine turno (workspace-check) e coordinatore GitHub. Usare prima di dichiarare finita una modifica a bin/, tests/, .claude/, .codex/ o .github/ della root.
---

# Verificare una modifica alla root

I test dicono che il codice fa quello che i test chiedono; qui si guarda la
modifica funzionare nel modo in cui la incontra un agente. Lavora nel tuo
worktree della root, con dati finti, e per ogni parte toccata prova anche un
caso che deve essere respinto. Hai finito quando, per ogni parte toccata, il
report mostra l'output di un caso che passa e di uno respinto.

1. **Controlli.** `node bin/workspace-check.mjs` controlla i file cambiati ed
   esegue i test legati: deve finire con `tutto verde`. Se tocchi la suite o il
   workflow, esegui anche `--all` (circa 8 minuti in locale; i test lenti sono
   in `SLOW_TESTS`). `--list` mostra cosa verrebbe controllato.

2. **Hook Bash** (`bin/hook-dispatch.mjs` e le guardie in `bin/`). Passa al
   dispatcher del worktree un comando che deve essere bloccato e uno vicino ma
   legittimo, sostituendo quelli d'esempio con i casi della tua modifica:

   ```bash
   payload() { printf '{"session_id":"verify","cwd":"%s","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"%s"}}' "$PWD" "$1"; }
   payload 'git stash' | node bin/hook-dispatch.mjs pre-bash; echo "exit=$?"          # atteso 2, motivo su stderr
   payload 'git status --short' | node bin/hook-dispatch.mjs pre-bash; echo "exit=$?" # atteso 0
   ```

3. **Controllo di fine turno** (`bin/workspace-check.mjs --stop-hook`). Uno
   stato nuovo evita che un esito in cache salti il controllo:

   ```bash
   printf '{"session_id":"verify","cwd":"%s"}' "$PWD" | WORKSPACE_CHECK_STATE_DIR="$(mktemp -d)" node bin/workspace-check.mjs --stop-hook; echo "exit=$?"
   ```

   Atteso 0 con i controlli verdi; con un JSON rotto nel worktree, 2 e l'elenco
   dei controlli falliti su stderr.

4. **Coordinatore e receiver.** launchd esegue una release congelata, quindi il
   codice del worktree non è quello che gira: prima del merge valgono i test.
   Dopo il merge esegui `bin/github-coordinator-release deploy`, poi
   `bin/gh-frontaliere health --alert-only` (nessun output significa sano) e
   `bin/gh-frontaliere status`.

5. **Report.** Nel body della PR, sotto `## Implementato`, scrivi i comandi
   eseguiti e gli esiti; quello che non hai potuto provare va in
   `## Non implementato (ancora)` con la causa.
