# Local mini-AI (Mistral) / Mini-IA locale (Mistral)

**[English](#english) | [Français](#francais)** · [← README](../README.md) · [Docs](README.md)

<a id="english"></a>

## English

The app can run a **small Mistral model on your computer** to handle simple messages right away. Nothing else to
install: no Ollama, no Python, no graphics card. The mini-AI does not replace your usual model: it **routes** each
message, and answers by itself only when the message is short and simple.

It is **off by default**. The chat offers it once with a small card (**Turn it on** / **Later**), but not on the first launch:
only after you have sent 5 messages in total. You can
change your mind any time in **Settings → Local mini-AI**.

### What it does

For each message, the mini-AI picks one of four routes, as a JSON object checked against the app's real tools:

| Route | Example | What happens |
|---|---|---|
| **answer** | "Hi!", "thanks", "what's 15% of 80?" | It replies by itself, in about 2–7 seconds. The message shows a **⚡ local answer** badge. Your usual model is not called. |
| **tool** | "Read notes.txt", "search the web for…" | It starts the first tool (with the normal permissions and approval cards), then your usual model continues and writes the answer. |
| **agent** | "Ask my Researcher to…" | The task goes to that agent. |
| **escalate** | anything long, unclear or complex | Your usual model handles it, exactly as before. |

It may only start a short list of safe tools (read and list files, search, web, memory, todo, skills, image
generation, transcription…), and `write_file` only for a **new** file in the conversation folder (an existing file
is never overwritten). Messages with attachments, IDC mode, developer mode and scheduled tasks always go to your
usual model. In Advanced mode, the technical trace shows each decision (a "router" line).

**Fallback:** if the mini-AI is off, still starting, too slow, gives an invalid answer or fails, your usual model
takes over silently. Nothing is lost. When the mini-AI is turned off, the app behaves exactly as before.

### The model

| | |
|---|---|
| Model | [Ministral 3 3B Instruct 2512](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF), official GGUF by Mistral AI, Q4_K_M |
| License | **Apache 2.0** (open weights, redistribution and fine-tuning allowed) |
| Download | **2.15 GB once** (2,147,023,008 bytes, SHA-256 `9ed150d4…3fc5f8`), plus the llama.cpp engine (13–26 MB, release b13072, SHA-256 checked) |
| Memory in use | about **2.6 GB** (0.5 GB + 2.1 GB of model file mapped from disk) |
| Needs | 64-bit Windows, macOS **13.3 or newer** (Apple Silicon or Intel) or Linux; **6 GB of RAM** or more (8 GB recommended) and **4 CPU cores** or more |
| Speed | about 10 tokens per second on 4 cores; the status line shows the speed measured on your computer |

The files go to your data folder: `AutonomousAgent/data/local-ai/`. The download shows its progress, can be
cancelled, and **resumes** where it stopped; every file is checked (SHA-256) before use. **Delete the downloaded
files** in Settings frees the space. The engine stops after 30 minutes without messages and starts again on the
next one (that first message goes to your usual model while it starts).

### Statuses in Settings

- **Off**: your usual model answers everything.
- **Downloading** (with progress and **Stop the download**), then **Starting**.
- **Ready ✓**: simple messages are handled on your computer. Try it with the test box.
- **A bit slow**: your computer generates less than 3 tokens per second, or 3 answers in a row took more than 20 s.
  The usual model takes over (fallback on). **Try again** tests again.
- **Not available on this computer**: less than 6 GB of RAM, less than 4 cores, macOS older than 13.3, or an
  unsupported platform. The RAM and core limits only apply to the built-in model.

### Your own model instead

Under **Settings → Local mini-AI → Choose the model**:

1. **Built-in model (recommended)**: the Mistral model above.
2. **My own GGUF file**: type the path of a `.gguf` file on your computer, or paste a download link (the app
   downloads it once, with resume). Use this for a fine-tuned router (see below) or any other small instruct model.
   It runs with the same embedded engine.
3. **An OpenAI-compatible server**: Ollama, LM Studio, llama-server, vLLM… Enter its address (for example
   `http://localhost:11434/v1`), the model name and, if needed, a key. The key is stored with your other keys and
   is never shown again. The server must support `response_format` with a JSON schema; any invalid answer falls
   back to your usual model.

### Privacy

The built-in engine listens only on `127.0.0.1` (your computer). With the built-in model or your own GGUF file,
the messages it routes never leave your computer. The only network use is the one-time download from GitHub
(llama.cpp) and Hugging Face (the model). With an OpenAI-compatible server, messages go to the server you entered.

### Train your own router (optional)

The [`orchestrator/`](../orchestrator/README.md) folder (not shipped in the app) fine-tunes Ministral 3 3B on the
app's real tools: dataset generator with a held-out test set, QLoRA training, GGUF Q4_K_M export and evaluation.
On a Windows PC with an NVIDIA card (for example a **Shadow PC**), from the repository folder, in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File orchestrator\run_on_gpu.ps1
```

Add `-Quick` for a ~10-minute test run. On Linux: `bash orchestrator/run_on_gpu.sh`. The result,
`orchestrator\out\router-q4_k_m.gguf`, goes in **My own GGUF file**. The base model, without fine-tuning,
gives a valid answer 100% of the time and the right route 77% of the time on the test set.

<a id="francais"></a>

## Français

L'appli peut faire tourner un **petit modèle Mistral sur ton ordinateur** pour traiter tout de suite les messages
simples. Rien d'autre à installer : pas d'Ollama, pas de Python, pas de carte graphique. La mini-IA ne remplace pas
ton modèle habituel : elle **aiguille** chaque message, et ne répond elle-même que quand il est court et simple.

Elle est **désactivée par défaut**. Le chat te la propose une fois avec une petite carte (**L'activer** /
**Plus tard**), mais pas au premier lancement : seulement après 5 messages
envoyés au total. Tu peux changer d'avis à tout moment dans **Réglages → Mini-IA locale**.

### Ce qu'elle fait

Pour chaque message, la mini-IA choisit une des quatre routes, sous forme d'un objet JSON vérifié par rapport aux
vrais outils de l'appli :

| Route | Exemple | Ce qui se passe |
|---|---|---|
| **answer** | « Salut ! », « merci », « combien font 15 % de 80 ? » | Elle répond elle-même, en 2 à 7 secondes environ. Le message porte un badge **⚡ réponse locale**. Ton modèle habituel n'est pas appelé. |
| **tool** | « Lis notes.txt », « cherche sur le web… » | Elle lance le premier outil (avec les autorisations et cartes de validation habituelles), puis ton modèle habituel continue et écrit la réponse. |
| **agent** | « Demande à mon Chercheur de… » | La tâche part chez cet agent. |
| **escalate** | tout ce qui est long, flou ou complexe | Ton modèle habituel s'en occupe, exactement comme avant. |

Elle ne peut lancer qu'une courte liste d'outils sûrs (lire et lister des fichiers, chercher, web, mémoire, todo,
compétences, génération d'images, transcription…), et `write_file` seulement pour un **nouveau** fichier dans le
dossier de la discussion (un fichier existant n'est jamais écrasé). Les messages avec pièces jointes, le mode IDC,
le mode développeur et les tâches planifiées vont toujours à ton modèle habituel. En mode avancé, la trace
technique montre chaque décision (une ligne « router »).

**Repli :** si la mini-IA est désactivée, encore en démarrage, trop lente, donne une réponse invalide ou plante,
ton modèle habituel prend le relais sans bruit. Rien n'est perdu. Quand la mini-IA est désactivée, l'appli se
comporte exactement comme avant.

### Le modèle

| | |
|---|---|
| Modèle | [Ministral 3 3B Instruct 2512](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF), GGUF officiel de Mistral AI, Q4_K_M |
| Licence | **Apache 2.0** (poids ouverts, redistribution et fine-tuning autorisés) |
| Téléchargement | **2,15 Go une seule fois** (2 147 023 008 octets, SHA-256 `9ed150d4…3fc5f8`), plus le moteur llama.cpp (13 à 26 Mo, version b13072, SHA-256 vérifié) |
| Mémoire utilisée | environ **2,6 Go** (0,5 Go + 2,1 Go de fichier modèle lu depuis le disque) |
| Il faut | Windows 64 bits, macOS **13.3 ou plus récent** (Apple Silicon ou Intel) ou Linux ; **6 Go de RAM** ou plus (8 Go conseillés) et **4 cœurs** ou plus |
| Vitesse | environ 10 tokens par seconde sur 4 cœurs ; la ligne d'état affiche la vitesse mesurée sur ton ordinateur |

Les fichiers vont dans ton dossier de données : `AutonomousAgent/data/local-ai/`. Le téléchargement affiche sa
progression, peut être arrêté et **reprend** là où il s'était arrêté ; chaque fichier est vérifié (SHA-256) avant
usage. **Supprimer les fichiers téléchargés** dans les Réglages libère la place. Le moteur s'arrête après 30
minutes sans message et redémarre au suivant (ce premier message va à ton modèle habituel pendant le démarrage).

### Les états dans les Réglages

- **Désactivée** : ton modèle habituel répond à tout.
- **Téléchargement** (avec la progression et **Arrêter le téléchargement**), puis **Démarrage**.
- **Prête ✓** : les messages simples sont traités sur ton ordinateur. Essaie-la avec la case de test.
- **Un peu lent** : ton ordinateur génère moins de 3 tokens par seconde, ou 3 réponses de suite ont pris plus de
  20 s. Ton modèle habituel prend le relais (repli actif). **Réessayer** refait le test.
- **Pas disponible sur cet ordinateur** : moins de 6 Go de RAM, moins de 4 cœurs, macOS plus ancien que 13.3, ou
  plateforme non prise en charge. Les limites de RAM et de cœurs ne s'appliquent qu'au modèle intégré.

### Ton propre modèle à la place

Dans **Réglages → Mini-IA locale → Choisir le modèle** :

1. **Modèle intégré (conseillé)** : le modèle Mistral ci-dessus.
2. **Mon propre fichier GGUF** : tape le chemin d'un fichier `.gguf` sur ton ordinateur, ou colle un lien de
   téléchargement (l'appli le télécharge une fois, avec reprise). Pratique pour un aiguilleur fine-tuné (voir
   plus bas) ou tout autre petit modèle instruct. Il tourne avec le même moteur intégré.
3. **Un serveur compatible OpenAI** : Ollama, LM Studio, llama-server, vLLM… Indique son adresse (par exemple
   `http://localhost:11434/v1`), le nom du modèle et, si besoin, une clé. La clé est rangée avec tes autres clés
   et n'est plus jamais affichée. Le serveur doit accepter `response_format` avec un schéma JSON ; toute réponse
   invalide repasse à ton modèle habituel.

### Confidentialité

Le moteur intégré n'écoute que sur `127.0.0.1` (ton ordinateur). Avec le modèle intégré ou ton fichier GGUF, les
messages qu'il aiguille ne quittent jamais ton ordinateur. Le seul usage du réseau est le téléchargement unique
depuis GitHub (llama.cpp) et Hugging Face (le modèle). Avec un serveur compatible OpenAI, les messages vont au
serveur que tu as indiqué.

### Entraîner ton propre aiguilleur (facultatif)

Le dossier [`orchestrator/`](../orchestrator/README.md) (pas inclus dans l'appli) fine-tune Ministral 3 3B sur les
vrais outils de l'appli : générateur de données avec un jeu de test mis de côté, entraînement QLoRA, export GGUF
Q4_K_M et évaluation. Sur un PC Windows avec une carte NVIDIA (par exemple un **PC Shadow**), dans le dossier du
dépôt, dans PowerShell :

```powershell
powershell -ExecutionPolicy Bypass -File orchestrator\run_on_gpu.ps1
```

Ajoute `-Quick` pour un essai d'une dizaine de minutes. Sous Linux : `bash orchestrator/run_on_gpu.sh`. Le
résultat, `orchestrator\out\router-q4_k_m.gguf`, se met dans **Mon propre fichier GGUF**. Le modèle de base, sans
fine-tuning, donne une réponse valide 100 % du temps et la bonne route 77 % du temps sur le jeu de test.
