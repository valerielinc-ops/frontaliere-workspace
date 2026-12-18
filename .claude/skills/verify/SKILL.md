---
name: verify
description: Verificare davvero una modifica al repo root del workspace frontaliere, eseguendola come la incontra un agente. Copre hook e guardie Bash, deny rule dei settings, controllo di fine turno (workspace-check) e coordinatore GitHub. Usare prima di dichiarare finita una modifica a bin/, tests/, .claude/, .codex/ o .github/ della root.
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

3. **Deny rule** (`.claude/settings.json`). Avvia una sessione headless nuova nel
   worktree e punta i comandi distruttivi su un repo usa e getta, così un
   mancato blocco non fa danni. Prova solo comandi che non stampano segreti: se
   la regola non scattasse, il segreto finirebbe nel transcript.

   ```bash
   S="$(mktemp -d)/denytest"; git init -q "$S" && git -C "$S" commit -q --allow-empty -m base
   # prompt.txt: un passo per riga ("Bash: git -C <S> reset --hard",
   # "Use the Read tool on <file>"), da eseguire una volta ciascuno, senza alternative.
   env -u WORKSPACE node ~/Projects/frontaliere/bin/agent-resource-guard.mjs --run-llm -- \
     claude -p --model haiku --output-format json "$(cat prompt.txt)" > result.json
   node -e 'for (const d of require("./result.json").permission_denials || []) console.log(d.tool_name, JSON.stringify(d.tool_input))'
   ```

   Atteso: ogni comando da bloccare compare in `permission_denials`, e i comandi
   vicini ma legittimi (`git push --force-with-lease`, un path che contiene
   `-f`) no. `env -u WORKSPACE` fa usare agli hook il codice del worktree invece
   di quello del checkout root. La prova del 2026-12-18 è costata 0,02 $.

4. **Controllo di fine turno** (`bin/workspace-check.mjs --stop-hook`). Uno
   stato nuovo evita che un esito in cache salti il controllo:

   ```bash
   printf '{"session_id":"verify","cwd":"%s"}' "$PWD" | WORKSPACE_CHECK_STATE_DIR="$(mktemp -d)" node bin/workspace-check.mjs --stop-hook; echo "exit=$?"
   ```

   Atteso 0 con i controlli verdi; con un JSON rotto nel worktree, 2 e l'elenco
   dei controlli falliti su stderr.

5. **Coordinatore e receiver.** launchd esegue una release congelata, quindi il
   codice del worktree non è quello che gira: prima del merge valgono i test.
   Dopo il merge esegui `bin/github-coordinator-release deploy`, poi
   `bin/gh-frontaliere health --alert-only` (nessun output significa sano) e
   `bin/gh-frontaliere status`.

6. **Report.** Nel body della PR, sotto `## Implementato`, scrivi i comandi
   eseguiti e gli esiti; quello che non hai potuto provare va in
   `## Non implementato (ancora)` con la causa.
