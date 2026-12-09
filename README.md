<p align="center"><img src="assets/icon.png" alt="" width="96" height="96"></p>

# autonomous-agent

**⬇ [Download page / Page de téléchargement](https://lanoixdesign.github.io/autonomous-agent/)** — Mac & Windows, free / gratuit

**[English](#english) | [Français](#francais)**

<a id="english"></a>

## English

**A personal AI assistant that runs on your computer: it reads and writes your files, searches the web and works
in teams of helpers, and it always asks you before doing anything risky.**

### ⬇ Download

#### 🍎 [Mac with Apple Silicon (M1, M2, M3, M4…)](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-macos-arm64.zip)
#### 🍏 [Mac with an Intel processor](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-macos-intel.zip)
#### 🪟 [Windows 10 / 11 (64-bit)](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-windows-x64.exe)

No Python, no install, no command line. All versions: [Releases](https://github.com/lanoixdesign/autonomous-agent/releases/latest).

![The chat window](docs/images/screenshot.png)

### System requirements for the local mini-AI (Ministral 3 3B)

The [local mini-AI](docs/orchestrator.md) is optional and **off by default**. These requirements are only for the
mini-AI. Without it, the app works on the computers listed under Download above (Mac with Apple Silicon or Intel,
Windows 10 / 11 64-bit).

| | |
|---|---|
| **Memory (RAM)** | 6 GB minimum, 8 GB recommended |
| **Processor** | runs on the CPU only, no graphics card needed; 4 cores or more |
| **Download** | the model: 2.15 GB, downloaded once (plus the llama.cpp engine, 13–26 MB); about 2.6 GB of memory in use while it runs |
| **Systems** | 64-bit Windows, macOS 13.3 or newer (Apple Silicon or Intel), Linux |
| **Speed** | about 10 tokens per second on 4 cores, so about 2–7 seconds per decision |

If your computer doesn't meet these requirements, the app says the mini-AI isn't available and uses your usual
model. The rest of the app keeps working.

### Get started in 3 steps

1. **Download** the file for your computer above and open it. The app opens **in its own window**
   (no browser, no command to type). The app is not signed yet: on a Mac, right-click the app → **Open**
   → **Open**; on Windows, **More info** → **Run anyway**
   ([details](docs/getting-started.md#opening-the-unsigned-app)).
2. **Add a free Groq key**: create one at [console.groq.com/keys](https://console.groq.com/keys) (free, no card),
   then paste it in the welcome screen (or ⚙ Settings → Keys). No key? Click **Try without a key**.
3. **Ask your question** in the chat, for example *"Summarise notes.txt"* or *"Find 3 ideas for a birthday
   dinner"*. When the assistant wants to change a file or send something, a card asks you first.

### Learn more

- [Getting started](docs/getting-started.md): first launch, settings, where your files and keys go
- [Simple and Advanced mode](docs/simple-mode.md): what a beginner sees, and where everything else is
- [Local mini-AI (Mistral)](docs/orchestrator.md): a small model on your computer answers simple messages right away, nothing to install
- [My own AI with Ollama](docs/ollama.md): no key, your own model (e.g. on a Shadow PC)
- [Gemini (Google AI Studio)](docs/gemini.md): a free key, good at code, multi-step work and looking at pictures
- [API keys and limits](docs/keys.md): several keys, backup keys, free-tier limits
- [Permissions and sandbox](docs/permissions.md): what the assistant may do, and how to change it
- [Swarm and IDC mode](docs/swarm.md): helpers working in parallel
- [Tools and skills](docs/tools.md) · [Connected services (MCP)](docs/mcp.md) · [Scheduled tasks](docs/schedules.md) · [Use from your phone](docs/phone.md) · [Telegram](docs/telegram.md)
- [Architecture](docs/architecture.md) · [Command line, development and tests](docs/development.md)
- [Security](docs/SECURITY.md) · [Version history](docs/changelog.md)

---

<a id="francais"></a>

## Français

**Un assistant IA personnel qui tourne sur ton ordinateur : il lit et écrit tes fichiers, cherche sur le web et
travaille en équipe d'assistants, et il te demande toujours ton accord avant toute action risquée.**

### ⬇ Télécharger

#### 🍎 [Mac avec puce Apple (M1, M2, M3, M4…)](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-macos-arm64.zip)
#### 🍏 [Mac avec processeur Intel](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-macos-intel.zip)
#### 🪟 [Windows 10 / 11 (64 bits)](https://github.com/lanoixdesign/autonomous-agent/releases/latest/download/AutonomousAgent-windows-x64.exe)

Pas de Python, rien à installer, aucune ligne de commande. Toutes les versions : [Releases](https://github.com/lanoixdesign/autonomous-agent/releases/latest).

![La fenêtre de chat](docs/images/screenshot.png)

### Exigences requises pour la mini-IA locale (Ministral 3 3B)

La [mini-IA locale](docs/orchestrator.md#francais) est facultative et **désactivée par défaut**. Ces exigences ne
concernent que la mini-IA. Sans elle, l'appli fonctionne sur les ordinateurs indiqués dans Télécharger ci-dessus
(Mac avec puce Apple ou Intel, Windows 10 / 11 64 bits).

| | |
|---|---|
| **Mémoire (RAM)** | 6 Go au minimum, 8 Go conseillés |
| **Processeur** | elle tourne uniquement sur le processeur (CPU), sans carte graphique ; 4 cœurs ou plus |
| **Téléchargement** | le modèle : 2,15 Go, une seule fois (plus le moteur llama.cpp, 13 à 26 Mo) ; environ 2,6 Go de mémoire utilisés pendant qu'elle tourne |
| **Systèmes** | Windows 64 bits, macOS 13.3 ou plus récent (puce Apple ou Intel), Linux |
| **Vitesse** | environ 10 tokens par seconde sur 4 cœurs, soit environ 2 à 7 secondes par décision |

Si ton ordinateur ne remplit pas ces conditions, l'appli indique que la mini-IA n'est pas disponible et utilise
ton modèle habituel. Le reste de l'appli continue de fonctionner.

### Démarrer en 3 étapes

1. **Télécharge** le fichier pour ton ordinateur ci-dessus et ouvre-le. L'appli s'ouvre **dans sa propre
   fenêtre** (pas de navigateur, aucune commande à taper). L'application n'est pas encore signée :
   sur Mac, clic droit sur l'application → **Ouvrir** → **Ouvrir** ; sur Windows, **Informations
   complémentaires** → **Exécuter quand même** ([détails](docs/getting-started.md#ouvrir-lapplication-non-signée)).
2. **Ajoute une clé Groq gratuite** : crée-la sur [console.groq.com/keys](https://console.groq.com/keys)
   (gratuit, sans carte), puis colle-la dans l'écran d'accueil (ou ⚙ Réglages → Clés). Pas de clé ? Clique sur
   **Essayer sans clé**.
3. **Pose ta question** dans le chat, par exemple *« Résume notes.txt »* ou *« Trouve 3 idées pour un dîner
   d'anniversaire »*. Quand l'assistant veut modifier un fichier ou envoyer quelque chose, une carte te demande
   d'abord ton accord.

### En savoir plus

- [Mode simple et mode avancé](docs/simple-mode.md#francais) : ce que voit un débutant, et où est tout le reste
- [Mini-IA locale (Mistral)](docs/orchestrator.md#francais) : un petit modèle sur ton ordinateur répond tout de suite aux messages simples, rien à installer
- [Ma propre IA avec Ollama](docs/ollama.md#francais) : sans clé, ton propre modèle (par exemple sur un PC Shadow)
- [Gemini (Google AI Studio)](docs/gemini.md#francais) : une clé gratuite, bonne pour le code, les tâches en plusieurs étapes et regarder tes images
- [Bien démarrer](docs/getting-started.md#francais) : premier lancement, réglages, où vont tes fichiers et tes clés
- [Clés d'API et limites](docs/keys.md#francais) : plusieurs clés, clés de secours, limites de l'offre gratuite
- [Permissions et bac à sable](docs/permissions.md#francais) : ce que l'assistant a le droit de faire, et comment le changer
- [Essaim et mode IDC](docs/swarm.md#francais) : des assistants qui travaillent en parallèle
- [Outils et compétences](docs/tools.md#francais) · [Services connectés (MCP)](docs/mcp.md#francais) · [Tâches planifiées](docs/schedules.md#francais) · [Utiliser depuis ton téléphone](docs/phone.md#francais) · [Telegram](docs/telegram.md#francais)
- [Architecture](docs/architecture.md#francais) · [Ligne de commande, développement et tests](docs/development.md#francais)
- [Sécurité](docs/SECURITY.md) · [Historique des versions](docs/changelog.md#francais)

---

MIT License — [LICENSE](LICENSE)
