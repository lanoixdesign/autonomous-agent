# WhatsApp Recap — compétence lecture seule / read-only skill

**[Français](#francais) | [English](#english)** · [← Docs](README.md)

<a id="francais"></a>

## Français

La compétence `whatsapp-recap` (intégrée à l'app, chargée avec `load_skill`) fait un récap des groupes
WhatsApp que **tu** as autorisés, avec des réponses proposées en texte à copier-coller. Elle n'envoie rien,
ne réagit à rien et ne marque rien comme lu.

### Exigences requises

- Un **Mac** avec l'app officielle **WhatsApp for Mac** installée et connectée. Elle demande **macOS 12.1 ou plus
  récent** (vérifié dans l'application : version 26.49, cible minimale macOS 12.1 ; la version du Mac App Store demande 15.5).
  macOS 11 (Big Sur) ne convient pas, même si Node 22 y tourne.
- **Node 22.16 ou plus**, puis `npm install -g @agentcomms/whatsapp` (commande `agent-whatsapp`, licence MIT).
- **Windows : non pris en charge** (le lecteur lit les fichiers de WhatsApp for Mac). Pas de client non officiel :
  WhatsApp peut bloquer le numéro. L'API officielle WhatsApp Business ne lit pas les groupes existants.

### Comment ça marche

- `agent-whatsapp` lit une **copie locale** des messages (index en texte clair, lisible par ton seul compte,
  effaçable avec `remove`). Aucun réseau, aucune session WhatsApp, aucun envoi possible par cet outil. Médias
  décrits, jamais ouverts (pas de transcription des notes vocales). Les lectures montrent l'état de la **dernière synchronisation**.
- L'assistant la lance avec l'outil **`shell`** (permission `execute`, « ask » par défaut : tu valides chaque commande).
- **Ce que l'app impose elle-même** (`src/whatsapp-guard.ts`) :
  - seules `agent-whatsapp sync`, `status`, `chats`, `read`, `search` sont permises à l'assistant, **dans tous les
    modes**, quoi qu'on écrive dans `permissions.yaml` (`commands.allow`, `--yolo`). `add`, `allow`, `deny`, `clear`,
    `remove`, `approve`, `draft` (même `--open`), `mcp`, les options `--config-dir`/`--state-dir`/… et l'outil
    `agentcomms` sont refusés, y compris via `npx`, `bash -c`, un chemin vers `cli.mjs` ;
  - le **bac à sable** (toujours actif en mode Simple) n'ajoute à sa liste que ces cinq sous-commandes de
    `agent-whatsapp` tout seul, sans chemin, sans `npx`, sans `;` `|` `&` `>`… ;
  - si **aucun groupe n'est autorisé** (`chatLists.allow` = 0 dans `agent-whatsapp status --no-check --json`),
    `chats`, `read` et `search` sont refusés (sinon tous les chats seraient visibles). En cas de doute, l'app refuse.
- **Pourquoi l'app le fait elle-même :** `agent-whatsapp add/allow/…` « refusent un agent », mais le logiciel ne
  reconnaît un agent que par des variables d'environnement de quelques outils connus (CLAUDECODE, CURSOR_AGENT,
  CODEX_HOME, GEMINI_CLI…). Son propre code le décrit comme « un garde-fou, pas une frontière de sécurité ».
  Autonomous Agent n'en pose aucune : la protection vient donc de l'app et de ta validation.
- Les compétences sont **intégrées au programme** (`src/builtin-skills.ts`, généré par `bun run skills:export`) :
  elles marchent dans l'app installée, qui n'a pas de dossier `skills/`.

### Premier réglage (toi, une fois, dans ton Terminal)

```bash
node -v   # 22.16 ou plus
npm install -g @agentcomms/whatsapp
agent-whatsapp add personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
agent-whatsapp chats --account personal/whatsapp --kind group
agent-whatsapp allow <identifiant-du-groupe> --account personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
```

macOS peut demander l'accès aux données d'une autre app : choisis « Autoriser » (évite « Accès complet au
disque », trop large). Commence par **un** groupe. Ensuite, dans l'app : « Fais-moi le récap WhatsApp du groupe
[nom]. N'envoie rien. » Prévenir les admins du groupe qu'un assistant lit les messages.

### MCP (optionnel)

Il n'y a **pas de `mcp.json`** dans Autonomous Agent. Les services MCP se connectent dans la page **Services**
(« un programme sur cet ordinateur ») et sont enregistrés dans `connectors.json` (dossier de données). L'assistant
les utilise avec `mcp_list` et `mcp_call` (permission « ask »). Le serveur de `@agentcomms/whatsapp` se lance par
`agent-whatsapp mcp --account personal/whatsapp` (stdio). Son installateur `mcp install` ne connaît pas Autonomous
Agent (clients : claude-code, claude-desktop, codex, cursor, gemini, vscode, json) : il faudrait saisir la commande
à la main, et l'outil `whatsapp_sync` n'est pas marqué lecture seule. **La voie recommandée reste la CLI** ci-dessus,
qui bénéficie des garde-fous de l'app. Non testé dans l'app.

### Limites connues

- Le format local de WhatsApp peut changer ; le lecteur refuse alors plutôt que de deviner (code 65).
- Paquet jeune (v0.37.0, 1 mainteneur, ~500 téléchargements/mois) ; il lit la copie locale, pas WhatsApp en ligne.
- Non testé sur un vrai Mac avec WhatsApp for Mac (voir la pull request).

### Tests

- `bun run check` : `scripts/check-whatsapp-guard.ts` (règles de refus, bac à sable, `permissions.yaml`, liste
  d'autorisation, outil `shell` avec un faux `agent-whatsapp`) et `scripts/check-builtin-skills.ts` (compétences
  intégrées). La CI compile le serveur, le lance **depuis un dossier vide** et vérifie `/skills` (`packaging/smoke.sh`).
- `scripts/e2e-whatsapp.ts` (manuel, sans Mac) : vrai `agent-whatsapp` + base `ChatStorage.sqlite` **synthétique**
  (`scripts/whatsapp-fixture.mjs`, données inventées), via l'outil `shell` de l'app.

### Collaboration Muse / Grok

Les échanges se font par commits sur la branche et par commentaires de la pull request, jamais par WhatsApp.
Aucun agent n'envoie de message WhatsApp, n'élargit la liste `allow` ni ne fusionne dans `main` sans l'accord de Micaël.

---

<a id="english"></a>

## English

The built-in `whatsapp-recap` skill (load it with `load_skill`) recaps the WhatsApp groups **you** allowed and
proposes replies as copy-paste text. It never sends, reacts or marks anything as read.

### Requirements

- A **Mac** with the official **WhatsApp for Mac** installed and signed in, on **macOS 12.1 or newer** (checked in the
  app: version 26.49, minimum target macOS 12.1; the Mac App Store build asks for 15.5). macOS 11 Big Sur does not
  qualify, although Node 22 runs there.
- **Node 22.16+**, then `npm install -g @agentcomms/whatsapp` (`agent-whatsapp`, MIT).
- **Windows: not supported** (the reader reads WhatsApp for Mac's files). No unofficial client: WhatsApp can ban the
  number. The official WhatsApp Business API cannot read existing groups.

### How it works

- `agent-whatsapp` reads a **local copy** of the messages (plain-text index, readable by your account only, deleted
  with `remove`). No network, no WhatsApp session, nothing can be sent with it. Media is described, never opened.
  Reads show the state at the **last sync**.
- The assistant runs it with the **`shell`** tool (`execute` permission, "ask" by default).
- **What the app enforces itself** (`src/whatsapp-guard.ts`):
  - only `agent-whatsapp sync`, `status`, `chats`, `read`, `search` are allowed for the assistant, **in every mode**,
    whatever `permissions.yaml` says (`commands.allow`, `--yolo`). `add`, `allow`, `deny`, `clear`, `remove`,
    `approve`, `draft` (even `--open`), `mcp`, `--config-dir`/`--state-dir`/… and the `agentcomms` tool are refused,
    also through `npx`, `bash -c` or a path to `cli.mjs`;
  - the **sandbox** (always on in Simple mode) only adds those five subcommands of a bare `agent-whatsapp`: no path,
    no `npx`, no `;` `|` `&` `>`;
  - if **no group is allowed** (`chatLists.allow` is 0 in `agent-whatsapp status --no-check --json`), `chats`, `read`
    and `search` are refused (otherwise every chat would be visible). When in doubt, the app refuses.
- **Why the app does it itself:** the CLI's "refuses an agent" check only recognises a few known coding agents by
  environment variable (CLAUDECODE, CURSOR_AGENT, CODEX_HOME, GEMINI_CLI…); its own code calls it "a speed bump,
  never a security boundary". Autonomous Agent sets none, so the protection comes from the app and your approvals.
- Skills are **embedded in the program** (`src/builtin-skills.ts`, generated by `bun run skills:export`), so they work
  in the installed app, which has no `skills/` folder.

### First setup (you, once, in your Terminal)

Same commands as above. macOS may ask to allow access to another app's data: choose "Allow" (avoid Full Disk Access).
Start with **one** group. Tell the group admins an assistant reads the messages.

### MCP (optional)

Autonomous Agent has **no `mcp.json`**. MCP services are connected on the **Services** page ("a program on this
computer") and stored in `connectors.json` (data folder); the assistant uses `mcp_list` / `mcp_call` ("ask").
The package's server is `agent-whatsapp mcp --account personal/whatsapp` (stdio). Its `mcp install` does not know
Autonomous Agent, so the command must be typed by hand, and `whatsapp_sync` is not marked read-only. **The CLI route
above is recommended** (it gets the app's guard rails). Not tested inside the app.

### Known limits

- WhatsApp's local format can change; the reader then refuses instead of guessing (exit 65).
- Young package (v0.37.0, one maintainer, ~500 downloads/month).
- **Not tested on a real Mac with WhatsApp for Mac** (see the pull request).

### Tests

`bun run check` (guard rules, sandbox, `permissions.yaml`, allow-list, `shell` tool with a fake `agent-whatsapp`,
built-in skills); CI starts the compiled server **from an empty folder** and checks `/skills` (`packaging/smoke.sh`); `scripts/e2e-whatsapp.ts`
(manual, no Mac needed) runs the real `agent-whatsapp` on a **synthetic** `ChatStorage.sqlite` through the app's `shell` tool.

### Muse / Grok collaboration

Through commits on the branch and pull-request comments, never through WhatsApp. No agent sends a WhatsApp
message, widens the `allow` list or merges into `main` without Micaël's approval.
