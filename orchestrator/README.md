# Kit d'entraînement du mini-orchestrateur · Local router training kit

> 🇫🇷 Français d'abord, 🇬🇧 English below.

Ce dossier n'est **pas** inclus dans l'application. Il sert à entraîner (fine-tuner) le petit modèle
local qui aiguille chaque message : répondre tout de suite, lancer un outil, confier la tâche à un de
tes agents, ou passer la main au modèle principal.

## 🇫🇷 En bref

- **Modèle de base** : [Ministral 3 3B Instruct 2512](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-BF16)
  (Mistral AI, licence **Apache 2.0** : poids ouverts, redistribution et fine-tuning autorisés).
- **Format de sortie** : un seul objet JSON par message, toujours valide grâce à la grammaire llama.cpp :

  ```json
  {"route":"answer","answer":"Salut ! Comment je peux t'aider ?"}
  {"route":"tool","tool":"web_search","arguments":{"query":"météo Lyon demain"}}
  {"route":"agent","agent":"Chercheur","task":"Trouver 3 articles récents sur le compost."}
  {"route":"escalate","reason":"complex"}
  ```
- **`tools.json`** : les 46 vrais outils de l'appli, le prompt et le schéma JSON, générés depuis le code
  TypeScript (`bun run orchestrator:tools`). La CI vérifie qu'il est à jour (`bun run lint`).

### Entraîner sur un PC Windows avec carte NVIDIA (par ex. Shadow PC) — une seule commande

Il te faut : Windows 10/11, une carte NVIDIA (8 Go de VRAM suffisent), Python 3.12
([python.org](https://www.python.org/downloads/), coche « Add to PATH »), ~25 Go de disque libre.
Dans PowerShell, à la racine du dépôt :

```powershell
powershell -ExecutionPolicy Bypass -File orchestrator\run_on_gpu.ps1
```

Le script fait tout : environnement Python, PyTorch CUDA, jeu de données, entraînement QLoRA, fusion
en fp16, conversion GGUF, quantification Q4_K_M, puis évaluation avec le même moteur que l'appli.
Résultat : `orchestrator\out\router-q4_k_m.gguf` (≈ 2 Go). Dans l'appli : **Réglages → Mini-IA locale → Choisir le
modèle → Mon propre fichier GGUF**, puis colle le chemin de ce fichier.

Pour un essai rapide (~10 min) : ajoute `-Quick`. Sous Linux : `bash orchestrator/run_on_gpu.sh`
(`QUICK=1` pour l'essai rapide).

### Les scripts un par un

| Script | Rôle |
|---|---|
| `generate_dataset.py` | Jeu de données bilingue FR/EN, déterministe (`--seed`), avec un jeu de test mis de côté (valeurs jamais vues à l'entraînement). |
| `stats.py` | Répartition des routes, intentions, langues, outils, taille des prompts, recouvrement train/test. |
| `train.py` | QLoRA (4 bits, LoRA r=16 sur le modèle de langue), perte calculée sur la réponse JSON uniquement. `--dry-run` vérifie tout sans GPU. |
| `export_gguf.py` | Fusion fp16 → GGUF → Q4_K_M avec llama.cpp, affiche le SHA-256. |
| `eval.py` | Précision sur le jeu de test via n'importe quel serveur compatible OpenAI (llama-server, LM Studio, Ollama…). |
| `common.py` | Prompt, schéma et validation, identiques au code de l'appli (`src/orchestrator-format.ts`). |

Score du modèle de base, sans fine-tuning (120 lignes de test, CPU 4 cœurs) : sortie valide 100 %,
bonne route 77 %, bonne décision 73 %. Le fine-tuning sert à monter ce chiffre.

## 🇬🇧 In short

This folder is **not** shipped in the app. It fine-tunes the small local model that routes each
message: answer right away, run one tool, hand the task to one of your agents, or escalate to the main
model.

- **Base model**: Ministral 3 3B Instruct 2512 by Mistral AI, **Apache 2.0** (open weights,
  redistribution and fine-tuning allowed).
- **Output**: one JSON object per message (see the examples above), always valid thanks to llama.cpp's
  JSON-schema grammar.
- **`tools.json`**: the app's 46 real tools, the prompt and the JSON schema, generated from the
  TypeScript code (`bun run orchestrator:tools`). CI checks it is up to date (`bun run lint`).

### Train on a Windows PC with an NVIDIA GPU (e.g. Shadow PC), in one command

You need Windows 10/11, an NVIDIA GPU (8 GB VRAM is enough), Python 3.12 and ~25 GB of free disk.
In PowerShell, at the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File orchestrator\run_on_gpu.ps1
```

It sets up Python and CUDA PyTorch, builds the dataset, runs QLoRA, merges in fp16, converts to GGUF,
quantizes to Q4_K_M and evaluates with the same engine as the app. Output:
`orchestrator\out\router-q4_k_m.gguf` (~2 GB). In the app: **Settings → Local mini-AI → Choose the
model → My own GGUF file**, then paste that file's path. Add `-Quick` for a ~10-minute test run. On Linux: `bash orchestrator/run_on_gpu.sh`.

Base model score before fine-tuning (120 test rows, 4 CPU cores): valid output 100%, right route 77%,
right decision 73%.
