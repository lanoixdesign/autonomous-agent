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
  - si **aucun groupe n'est autorisé** (ligne `lists   0 allowed, …` de `agent-whatsapp status --no-check --account personal/whatsapp` ;
    le format JSON est aussi reconnu), `chats`, `read` et `search` sont refusés (sinon tous les chats seraient visibles).
    En cas de doute, l'app refuse ;
  - `sync`, `chats`, `read` et `search` doivent nommer le compte (`--account personal/whatsapp` ou `--account=personal/whatsapp`) :
    sans lui, l'outil répond « required option '--account <name>' not specified ». L'app refuse alors et indique `--account` ;
    la vérification qu'elle lance elle-même passe aussi `--account`. Seules les options de lecture connues (`--account`,
    `--kind`, `--limit`, `--before`, `--chat`, `--sender`, `--json`, `--no-color`, `--no-check`) sont acceptées.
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

### Réglages → WhatsApp (l'écran)

> Je te fais un récap de tes groupes et je te propose des réponses. C'est toujours toi qui choisis et qui envoies.

Ouvre **Réglages**, carte **WhatsApp**, puis « Ouvrir les réglages WhatsApp » (adresse `/whatsapp`).

- **Programme** : l'app cherche `agent-whatsapp` dans le PATH, puis dans `~/.nvm/versions/node/*/bin`
  (la version la plus récente d'abord), `/opt/homebrew/bin`, `/usr/local/bin`, `~/.volta/bin`,
  `~/.local/bin`, `~/.npm-global/bin`. L'app de bureau démarre avec un PATH court : si elle ne le
  trouve pas, tape `which agent-whatsapp` dans le Terminal et colle le chemin dans le champ (il doit
  finir par `/agent-whatsapp`). Le même chemin sert à l'outil `shell` de l'assistant.
- **Discussions** : une case par groupe ou discussion, puis « Autoriser ». L'app lance alors
  `agent-whatsapp allow <id>` (une fois par case) puis `sync`. « Retirer » lance `deny <id>` puis `sync`.
  « Choisir d'autres discussions » vide les listes (`clear`), relit WhatsApp (`sync`) et recoche ton
  choix précédent : tant que tu n'as pas recliqué sur « Autoriser », l'assistant ne peut rien lire
  (0 autorisé = refus).
- **Réponses proposées** : l'assistant écrit 1 à 3 réponses par discussion dans
  `whatsapp/replies.json` (avec ton accord, outil `write_file`). L'écran les montre, modifiables.
  Seules les discussions autorisées apparaissent ; le nom et le numéro viennent de `agent-whatsapp`,
  jamais du fichier.
- **Boutons** (toujours un clic de ta part, l'assistant n'envoie jamais rien) :
  - discussion privée avec un numéro : **« Déposer en brouillon »** ouvre
    `whatsapp://send?phone=<chiffres>&text=<texte>` (sinon `https://wa.me/<chiffres>?text=`). Testé sur
    macOS 12.7.6 avec WhatsApp for Mac : le texte arrive dans la bonne discussion, reste en brouillon
    si tu n'envoies pas, et se synchronise comme brouillon. WhatsApp passe un instant au premier plan :
    c'est pour ça que ça ne se fait que sur ton clic, jamais en arrière-plan ;
  - groupe (ou numéro masqué) : **« Ouvrir et choisir le groupe »** ouvre `https://wa.me/?text=<texte>`.
    Un lien WhatsApp ne peut pas viser un groupe : WhatsApp montre la liste des discussions avec le
    texte prêt, tu choisis le groupe et tu appuies sur Envoyer ;
  - **« Copier »**.
- **Programmer un envoi** : WhatsApp le permet sur téléphone (appui long sur Envoyer, depuis le
  25/11/2026). Il n'y a ni lien ni API pour ça : tu le programmes toi-même dans WhatsApp.

- **Sections et sélection** : la liste des cases est séparée en **Groupes**, **Messages privés**
  (`direct`, et `hidden-number` pour un numéro masqué) et **Autres** (tout autre type renvoyé par
  `chats`, par exemple `channel`), selon le `kind` renvoyé par `agent-whatsapp chats`. Chaque titre
  montre le nombre de discussions. **« Tout sélectionner »** et **« Tout désélectionner »** existent
  en haut de la liste (toute la liste) et dans chaque section. Ces boutons ne font que cocher ou
  décocher : rien n'est autorisé tant que tu n'as pas cliqué sur **« Autoriser »**.
- **Serveur lancé depuis le terminal d'un assistant IA** : `agent-whatsapp` repère des variables
  d'environnement d'agents (`CURSOR_AGENT`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`,
  `CODEX_HOME`, `GEMINI_CLI`, `AGENT_COMMS_AGENT`) et refuse alors `allow`, `deny` et `clear` :
  « only a person changes which chats an agent may see ». Le serveur transmet son environnement à
  l'outil et ne doit pas cacher ces variables. L'écran affiche alors : « agent-whatsapp refuse :
  “seul un humain change les discussions qu'un agent peut voir”. Le serveur a été lancé depuis le
  terminal d'un assistant IA (il voit des variables comme CURSOR_AGENT). Quitte-le, puis lance
  l'application toi-même, depuis le Finder ou ton propre Terminal, et réessaie. »

Sécurité des routes (`GET /whatsapp/status`, `GET /whatsapp/chats`, `POST /whatsapp/allow`,
`/deny`, `/reset`, `GET /whatsapp/replies`, `POST /whatsapp/open`, `/cli-path`) : jeton CSRF de la
page **et** requête venant de cet ordinateur (loopback, sans en-tête de proxy ou de tunnel : pas
depuis le téléphone). `execFile` avec des arguments fixes, compte et identifiant validés. `open`
reçoit le compte, la discussion et le texte (jamais un lien) : le serveur vérifie que la discussion
est autorisée et visible, prend le type et le numéro chez `agent-whatsapp` et construit lui-même le
lien (un numéro arbitraire est refusé). La requête doit aussi venir de la page : `Host` local,
`Origin` et `Sec-Fetch-Site` identiques à la page si le navigateur les envoie. La liste complète des discussions (avant
« Autoriser ») reste dans cette page : elle n'est jamais donnée à l'assistant. L'assistant n'a aucun
outil pour ces routes ; son navigateur et `web_fetch` refusent localhost, et le garde refuse toute
commande qui cite ces routes ou un lien `whatsapp://` / `wa.me`. Ses refus durs (`allow`, `deny`,
`draft`…) ne changent pas.

**Limite honnête** : le garde de l'assistant lit le texte de la commande. Il ne peut pas voir ce
qu'un script écrit avec `write_file` puis lancé avec `node` ou `python3` ferait en secret, et le jeton
CSRF (`/conv/csrf`) est lisible par tout programme de cet ordinateur (comme pour le reste de
l'application). La vraie barrière contre un assistant manipulé est donc la **permission `execute`** :
ne l'accorde pas à la légère (laisse « demander » et lis chaque commande). Les contrôles `Origin` /
`Host` protègent contre d'autres pages web, pas contre un programme local. Le test manuel du
brouillon direct (macOS 12.7.6) a été fait avec les liens, pas encore avec le bouton de l'app ;
le bouton a ensuite été essayé par Micaël dans le navigateur (serveur seul).

### Ce que le vrai test sur Mac a montré

Test fait avec Micaël sur un MacBook Air : macOS 12.7.6 Intel, Node 22.24, `@agentcomms/whatsapp` 0.37.0, WhatsApp for Mac.

- `status` marche sans `--account` ; aucune demande d'autorisation de macOS, aucun code 75, 77 ou 65.
- `sync`, `chats`, `read`, `search` **exigent `--account personal/whatsapp`** (sinon « required option '--account <name>' not specified »).
- Avant tout `allow`, `chats --kind group` liste **tous** les groupes : l'app doit refuser dans ce cas, et elle le fait.
- Après `allow`, `status` montre « lists   1 allowed, 0 denied », `chats` ne liste que le groupe autorisé, et lire un
  autre groupe donne « no chat … in "personal/whatsapp" ».
- Une lecture peut ne contenir que des entrées `group-event` (arrivées, départs), sans texte ; les expéditeurs peuvent
  apparaître comme identifiants bruts (`…@lid`, `…@s.whatsapp.net`). La skill les ignore et écrit « un membre ».
- La sortie de `read` finit par « Older messages remain: --before N » s'il reste des messages plus anciens, puis
  « As of the last sync, … ».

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
- Testé en ligne de commande sur un vrai Mac (macOS 12.7.6) ; le récap **dans l'app** reste à tester.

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
  - if **no group is allowed** (`lists   0 allowed, …` line of `agent-whatsapp status --no-check --account personal/whatsapp`;
    the JSON format is recognised too), `chats`, `read` and `search` are refused (otherwise every chat would be visible).
    When in doubt, the app refuses;
  - `sync`, `chats`, `read` and `search` must name the account (`--account personal/whatsapp` or `--account=personal/whatsapp`):
    without it the tool answers "required option '--account <name>' not specified". The app then refuses and points to
    `--account`; the check it runs itself also passes `--account`. Only known read options (`--account`, `--kind`,
    `--limit`, `--before`, `--chat`, `--sender`, `--json`, `--no-color`, `--no-check`) are accepted.
- **Why the app does it itself:** the CLI's "refuses an agent" check only recognises a few known coding agents by
  environment variable (CLAUDECODE, CURSOR_AGENT, CODEX_HOME, GEMINI_CLI…); its own code calls it "a speed bump,
  never a security boundary". Autonomous Agent sets none, so the protection comes from the app and your approvals.
- Skills are **embedded in the program** (`src/builtin-skills.ts`, generated by `bun run skills:export`), so they work
  in the installed app, which has no `skills/` folder.

### First setup (you, once, in your Terminal)

Same commands as above. macOS may ask to allow access to another app's data: choose "Allow" (avoid Full Disk Access).
Start with **one** group. Tell the group admins an assistant reads the messages.

### Settings → WhatsApp (the screen)

> I recap your groups and suggest replies. You always choose and send.

Open **Settings**, **WhatsApp** card, "Open WhatsApp settings" (`/whatsapp`).

- **Program**: the app looks for `agent-whatsapp` on PATH, then in `~/.nvm/versions/node/*/bin`
  (newest first), `/opt/homebrew/bin`, `/usr/local/bin`, `~/.volta/bin`, `~/.local/bin`,
  `~/.npm-global/bin`. The desktop app starts with a short PATH; if it is not found, run
  `which agent-whatsapp` and paste the path in the field (must end with `/agent-whatsapp`). The
  agent's `shell` tool uses the same lookup.
- **Chats**: one checkbox per group or chat, then "Allow" → `agent-whatsapp allow <id>` per box,
  then `sync`. "Remove" → `deny <id>` + `sync`. "Choose other chats" → `clear` + `sync`, previous
  choice pre-ticked; until you click "Allow" again the agent cannot read anything (0 allowed = refused).
- **Suggested replies**: the agent writes 1–3 replies per chat to `whatsapp/replies.json`
  (`write_file`, with your approval). The screen shows them, editable. Only allowed chats appear;
  name and number come from `agent-whatsapp`, never from the file.
- **Buttons** (always your click; the agent never sends):
  - private chat with a number: **"Save as draft"** opens `whatsapp://send?phone=<digits>&text=<text>`
    (fallback `https://wa.me/<digits>?text=`). Tested on macOS 12.7.6 with WhatsApp for Mac: the text
    lands in the right chat, stays as a draft if not sent, and syncs as a draft. WhatsApp briefly comes
    to the front, so this only happens on your click, never in the background;
  - group (or hidden number): **"Open and pick the group"** opens `https://wa.me/?text=<text>`.
    WhatsApp links cannot target a group: WhatsApp shows its chat picker with the text ready, you
    pick the group and press Send;
  - **"Copy"**.
- **Scheduling**: WhatsApp allows it on phones (long-press Send, since 25 Nov 2026). There is no link
  or API for it, so you schedule it in WhatsApp yourself.

- **Sections and selection**: the checkbox list is split into **Groups**, **Private chats**
  (`direct`, and `hidden-number` for a hidden number) and **Other** (any other kind returned by
  `chats`, e.g. `channel`), based on the `kind` returned by `agent-whatsapp chats`. Each header shows
  the count. **"Select all"** and **"Deselect all"** appear above the list (whole list) and in each
  section. They only tick or untick boxes: nothing is allowed until you click **"Allow"**.
- **Server started from an AI agent's shell**: `agent-whatsapp` detects agent environment variables
  (`CURSOR_AGENT`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_HOME`, `GEMINI_CLI`,
  `AGENT_COMMS_AGENT`) and then refuses `allow`, `deny` and `clear`: "only a person changes which
  chats an agent may see". The server passes its environment to the tool and must not hide these
  variables. The screen then says the server was started from an AI assistant's shell and asks you to
  quit it and start the app yourself, from the Finder or your own Terminal.

Route safety: the page's CSRF token **and** a request from this computer (loopback, no proxy/tunnel
headers, so not from the phone). `execFile` with fixed args, validated account and chat id. `open`
receives the account, chat and text (never a link): the server checks that the chat is allowed and
visible, takes its kind and number from `agent-whatsapp`, and builds the link itself (an arbitrary
number is refused). The request must also come from the page: local `Host`, and `Origin` /
`Sec-Fetch-Site` equal to the page when the browser sends them. The full chat list (before "Allow") stays in this page and
is never given to the agent. The agent has no tool for these routes; its browser and `web_fetch`
refuse localhost, and the guard refuses any command naming these routes or a `whatsapp://` / `wa.me`
link. Its hard denies (`allow`, `deny`, `draft`…) are unchanged.

**Honest limit**: the assistant guard reads the command text. It cannot see what a script written with
`write_file` and run with `node` or `python3` would do, and the CSRF token (`/conv/csrf`) can be read by
any program on this computer (as for the rest of the app). The real barrier against a manipulated
assistant is therefore the **`execute` permission**: do not grant it lightly (keep "ask" and read
each command). The `Origin` / `Host` checks protect against other web pages, not against a local
program. The direct-draft manual test (macOS 12.7.6) was done with the links, not yet with the app's
button; Micaël then tried the button in the browser (server only).

### What the real Mac test showed

Test run with Micaël on a MacBook Air: macOS 12.7.6 Intel, Node 22.24, `@agentcomms/whatsapp` 0.37.0, WhatsApp for Mac.

- `status` works without `--account`; no macOS permission prompt, no exit code 75, 77 or 65.
- `sync`, `chats`, `read`, `search` **require `--account personal/whatsapp`** (otherwise "required option '--account <name>' not specified").
- Before any `allow`, `chats --kind group` lists **all** groups: the app must refuse in that case, and it does.
- After `allow`, `status` shows "lists   1 allowed, 0 denied", `chats` lists only the allowed group, and reading another
  group gives "no chat … in "personal/whatsapp"".
- A read can contain only `group-event` entries (joins, leaves) with no text; senders may show as raw ids (`…@lid`,
  `…@s.whatsapp.net`). The skill skips them and writes "un membre".
- The `read` output ends with "Older messages remain: --before N" if older messages remain, then "As of the last sync, …".

### MCP (optional)

Autonomous Agent has **no `mcp.json`**. MCP services are connected on the **Services** page ("a program on this
computer") and stored in `connectors.json` (data folder); the assistant uses `mcp_list` / `mcp_call` ("ask").
The package's server is `agent-whatsapp mcp --account personal/whatsapp` (stdio). Its `mcp install` does not know
Autonomous Agent, so the command must be typed by hand, and `whatsapp_sync` is not marked read-only. **The CLI route
above is recommended** (it gets the app's guard rails). Not tested inside the app.

### Known limits

- WhatsApp's local format can change; the reader then refuses instead of guessing (exit 65).
- Young package (v0.37.0, one maintainer, ~500 downloads/month).
- Tested on the command line on a real Mac (macOS 12.7.6); the recap **inside the app** is still to be tested.

### Tests

`bun run check` (guard rules, sandbox, `permissions.yaml`, allow-list, `shell` tool with a fake `agent-whatsapp`,
built-in skills); CI starts the compiled server **from an empty folder** and checks `/skills` (`packaging/smoke.sh`); `scripts/e2e-whatsapp.ts`
(manual, no Mac needed) runs the real `agent-whatsapp` on a **synthetic** `ChatStorage.sqlite` through the app's `shell` tool.

### Muse / Grok collaboration

Through commits on the branch and pull-request comments, never through WhatsApp. No agent sends a WhatsApp
message, widens the `allow` list or merges into `main` without Micaël's approval.
