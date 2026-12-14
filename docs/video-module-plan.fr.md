# Plan — Montage vidéo assisté (module optionnel) pour autonomous-agent

> Document de **planification uniquement** : aucun code, aucun commit, aucune PR, aucun push.
> Base : `main` au merge **39bf38f** (v0.13.0 + PR #64 « un agent = une discussion » + PR #65 « accueil simplifié »).
> Rédigé le 14/12/2026 pour Micaël. Ton de l'app : français, « tu », calme, pour débutants.
> Je n'ai touché ni à la PR #62 (brouillon) ni aux issues #53–#61. Aucune clé API n'a été lue, affichée ou journalisée.

---

## 0. Résumé en 12 lignes

1. Le montage vidéo est un **module optionnel** (je l'appelle « module », pas « brique » : dans le code, *brique* désigne déjà les mini-apps d'interface de `bricks/`). Rien n'est ajouté à l'app de base.
2. Au premier besoin (l'utilisateur dépose une vidéo), une carte dans la discussion propose de **télécharger le module** (taille affichée, bouton « Télécharger », « Plus tard »). Il s'installe dans `AutonomousAgent/data/addons/video/`, vérifié par SHA-256, et se désinstalle en un clic.
3. Contenu : **ffmpeg** (+ ffprobe), **whisper.cpp** (`whisper-cli`), une police pour les sous-titres, puis un **modèle de voix** (60 Mo « base » ou 190 Mo « petit », choisi selon la vitesse mesurée sur l'ordinateur).
4. Le mécanisme de téléchargement **existe déjà** : `src/local-engine.ts` (mini-IA Mistral) sait télécharger avec reprise (Range), vérifier le SHA-256, extraire, lancer un process local et afficher la progression. On le réutilise tel quel (petite extraction dans `src/downloads.ts`).
5. L'agent travaille par **outils** (`video_probe`, `video_transcribe`, `video_plan_write`, `video_render`…). Les outils de montage n'apparaissent que si le module est installé ; un seul outil de découverte est toujours présent.
6. **Garde-fou central** : le rendu n'est possible que si **l'utilisateur a cliqué « Valider »** (route protégée par CSRF que l'agent ne peut pas appeler). Rien n'est publié : l'export n'écrit que dans le dossier de travail.
7. Édition par le texte : le transcript est une liste de mots horodatés ; supprimer des mots = ajouter des plages à « couper » dans une liste de décisions de montage (EDL) ; le rendu ne garde que le complément (avec marges et micro-fondus audio).
8. Exports 16:9 / 9:16 / 1:1 + sous-titres SRT (fichier) ou incrustés (libass). Recettes ffmpeg ci-dessous, **recette 9:16 + coupes + sous-titres testée ici** (ffmpeg 7.1.5 : sortie 1080×1920, durée 6,5 s = 2,5 + 4,0 attendues).
9. **Constat important** : l'envoi d'un fichier par l'interface actuelle est limité à **20 Mo par fichier / 50 Mo par message** (base64 dans du JSON). Une vidéo ne passe pas : il faut une **route d'upload en flux** (octets bruts, 4 Go max) — c'est le premier chantier technique.
10. Les outils actuels sont limités à **600 s** (outil `shell`) : transcription et rendu doivent être des **tâches de fond** avec progression, pas des appels bloquants.
11. MVP en ~1 semaine : installation du module + dépôt de vidéo + transcription locale + plan de montage par l'agent + validation + rendu 16:9 + SRT (**sans éditeur visuel**, tout dans la discussion). L'éditeur de texte avec aperçu vient en phase 2.
12. Effort total estimé : **~18 à 26 jours de travail** (détail §12). Le plus gros risque : la **vitesse de transcription sur vieux Mac Intel** et la **taille réelle du module** (≈ 100 à 260 Mo selon le modèle, pas 40–80 Mo comme je l'avais dit trop vite : cela ne vaut que pour ffmpeg seul).

---

## 1. Ce que j'ai trouvé dans le code (état des lieux)

### 1.1 Ce qui existe et qu'on réutilise

| Besoin | Existant | Fichier |
|---|---|---|
| Télécharger gros fichier avec reprise, progression, SHA-256, taille attendue, marqueur `.ok` | `downloadFile()`, `sha256File()`, `EngineError` | `src/local-engine.ts` |
| Table « plateforme → fichier, sha256, taille » pinée (`darwin-arm64`, `darwin-x64`, `win32-x64`…) | `ENGINE_ASSETS`, `platformKey()` | `src/local-engine.ts` |
| Extraction d'archive (`tar -xf`, bsdtar sur Windows 10+/macOS) | `installEngine()` | `src/local-engine.ts` |
| Process enfant local + pidfile + arrêt à la sortie + nettoyage d'un process resté | `LlamaServer` | `src/local-engine.ts` |
| Machine à états (off / needs_download / downloading / ready / error / unsupported), progression, annulation, suppression des fichiers | `LocalOrchestrator` (`view()`, `prepare()`, `cancel()`, `removeDownloads()`) | `src/local-orchestrator.ts` |
| Routes `GET/POST /app/local-orchestrator[/prepare|/cancel|/remove|/test]` | modèle à copier pour `/app/video-addon` | `src/server.ts` l.540–575 |
| Carte Réglages avec statut, barre de progression, bouton annuler | `<section id="localai">` + clés i18n `lo.*` | `src/ui/assets.json` (page settings) |
| Bandeau d'opt-in discret dans le chat (après 5 messages) | `loBanner()`, `#lobanner` | `src/ui/assets.json` (page chat) |
| Nettoyage d'environnement avant de lancer un process (retire KEY/TOKEN/SECRET/PASSWORD) | `scrubbedEnv()` | `src/redact.ts` |
| Masquage des clés dans les textes/journaux | `redactText()` | `src/redact.ts` |
| Résolution sûre d'un chemin dans l'espace de travail | `resolveWorkspacePath`, `resolveWritablePath`, `h.workspacePath()` | `src/tools.ts`, `src/harness.ts` |
| Auth par jeton **ou cookie** `aa_session` (donc une balise `<video>` fonctionne même en mode jeton) | `authCheck()` | `src/server.ts` |
| CSRF sur toutes les routes qui modifient | `requireCsrf` (en-tête `x-csrf-token`) | `src/server.ts` |
| Patron « page / carte ajoutée hors du gros `assets.json` généré » | `src/ui/whatsapp-page.ts` (carte WhatsApp injectée par `render.ts`) | `src/ui/` |
| Transcription audio via Gemini (texte seul, **sans horodatage mot à mot**) | `audio_transcribe` → `transcribeAudioFile()` | `src/tools.ts`, `src/creative.ts` |
| Dossier de données de l'app (bac à sable des outils : l'agent n'y accède pas) | `AGENT_STATE` = `~/AutonomousAgent/data`, `denyPaths = [stateDir]` | `src-tauri/src/main.rs`, `src/harness.ts` |
| Skills embarqués (fichier markdown) régénérés par script | `skills/*/SKILL.md` → `src/builtin-skills.ts` (`bun run skills:export`) | `skills/`, `scripts/export-builtin-skills.ts` |

### 1.2 Ce qui bloque ou demande de l'attention

1. **Upload limité** : `maxUploadBytes = 20 Mo`, `maxMessageBytes = 50 Mo`, fichiers envoyés en base64 dans un JSON (`express.json({limit:'64mb'})`). → Nouvelle route d'upload en flux (voir §4.4).
2. **Outils limités à 600 s** (`runShell` : `Math.min(timeout, 600)`) et `shellTimeout: 30` par défaut. → Tâches de fond avec suivi (§5.3).
3. **Liste d'outils figée dans plusieurs scripts** : `scripts/check-orchestrator-tools.ts` exige **exactement 46 outils** et que `orchestrator/tools.json` soit identique au code ; `scripts/check-agent-ui.ts` exige que **chaque outil du catalogue** apparaisse dans `TOOL_GROUPS` de la page chat. → Tout ajout d'outil « par défaut » oblige à mettre à jour ces trois endroits (compteur, `bun run orchestrator:tools`, groupes d'outils). C'est une raison de n'ajouter qu'**un** outil permanent (§5.1).
4. **Nom « brique » déjà pris** (`BrickLibrary`, dossier `bricks/`, routes `/bricks`) : éviter la confusion dans le code **et** dans l'interface → « module ».
5. **Fenêtre Tauri** : `tauri.conf.json` ne fixe pas `dragDropEnabled`. Sous Windows (WebView2), le glisser-déposer HTML5 de fichiers peut être intercepté par Tauri s'il est activé (valeur par défaut). **À tester** ; correctif probable : `"dragDropEnabled": false` dans la fenêtre `main`. Prévoir aussi un bouton « Choisir une vidéo » (sélecteur de fichier classique) qui marche partout.
6. **Version minimale de macOS** : `tauri.conf.json` dit `minimumSystemVersion 13.0` alors que la doc et le moteur llama.cpp disent **13.3**. Le module doit refuser de s'installer sous 13.3 (réutiliser `MIN_DARWIN = [22, 4]`). À harmoniser séparément (hors périmètre).
7. **Machines de test de Micaël** : son Mac Intel est en macOS 11.7.10 et son MacBook Air en 12.7.6 → **la fenêtre de l'app ne peut pas y tourner** (13.3 minimum). Les mesures de vitesse sur « vrai Intel ≥ 13.3 » devront se faire sur le runner CI `macos-15-intel` (virtualisé, donc indicatif) ou une autre machine.
8. **Taille du JSON de pages** : `assets.json` est un fichier généré de ~500 Ko ; ne pas y ajouter l'éditeur vidéo. Suivre le patron `whatsapp-page.ts` : nouveau fichier `src/ui/video-page.ts` qui rend la page et la carte Réglages.

---

## 2. Principes de conception (issus de tes consignes)

- **Optionnel et paresseux** : rien n'est téléchargé avant qu'une personne veuille monter une vidéo (ou ouvre Réglages → Montage vidéo). La taille de l'app ne change pas (aucun ajout à `bun build --compile`, `release.yml` inchangé pour l'app).
- **L'agent propose, l'utilisateur valide** : aucun rendu sans clic « Valider » ; aucune publication ; aucun envoi réseau de la vidéo (seul l'**audio** peut partir chez un fournisseur d'IA, uniquement si l'utilisateur choisit ce mode, et c'est écrit en clair).
- **Débutant d'abord** : un seul bouton par étape, des mots simples, pas de jargon (« module », « voix → texte », pas « whisper » dans les titres).
- **Sobre en crédits** : transcription locale par défaut (gratuit) ; mode API seulement sur choix explicite.
- **Sûr** : binaires vérifiés par SHA-256 épinglé **dans le code de l'app** ; process lancés **sans shell** (tableau d'arguments) ; environnement nettoyé ; chemins limités à l'espace de travail ; jamais d'URL en entrée de ffmpeg.

---

## 3. Architecture du module

### 3.1 Vue d'ensemble

```
Interface (chat / Réglages / page /video)
        │  CSRF
        ▼
src/server.ts ──► src/video/routes.ts   (upload, projets, jobs, média Range, module)
                       │
      ┌────────────────┼──────────────────────────┐
      ▼                ▼                          ▼
src/video/addon.ts   src/video/jobs.ts       src/video/tools.ts
(manifeste, état,    (file de tâches,        (outils de l'agent,
 install/désinstall) progression, annulation) ajoutés si module installé)
      │                │
      ▼                ▼
src/downloads.ts    src/video/ffmpeg.ts  (constructeurs d'arguments + parseurs : purs, testables)
(extrait de          src/video/whisper.ts (lancement whisper-cli, parse JSON → mots)
 local-engine.ts)    src/video/edl.ts     (mots coupés → plages gardées, validation, SRT recalé)
```

Tout le code « pur » (calcul des plages, arguments ffmpeg, parseurs) est séparé du code qui lance des process : les scripts de contrôle n'ont pas besoin de ffmpeg pour tourner dans `bun run lint`.

### 3.2 Emplacement des fichiers sur l'ordinateur de l'utilisateur

```
~/AutonomousAgent/
├─ data/                                  (AGENT_STATE : invisible pour les outils de l'agent)
│  └─ addons/video/
│     ├─ addon.json                       (état installé : version, composants, dates, tailles)
│     ├─ 1.0.0/
│     │  ├─ bin/ffmpeg(.exe)  bin/ffprobe(.exe)  bin/whisper-cli(.exe) (+ .dll sous Windows)
│     │  ├─ fonts/NotoSans-Bold.ttf (ou Inter)   + licence OFL
│     │  └─ LICENSES/ (FFmpeg GPL-3.0, whisper.cpp MIT, police OFL, NOTICE.txt, SOURCES.txt)
│     ├─ models/ggml-small-q5_1.bin (+ .ok)   (téléchargés à part, un ou plusieurs)
│     └─ downloads/  (archives en cours, supprimées après extraction)
└─ workspace/                             (visible : fichiers de l'utilisateur)
   └─ Montage/<nom-du-projet>/
      ├─ source.mp4                       (vidéo déposée ; ou référence si le fichier est déjà dans l'espace de travail)
      ├─ proxy.mp4                        (aperçu léger 540p, créé à la demande)
      ├─ audio.wav                        (16 kHz mono, temporaire)
      ├─ transcript.json                  (mots + horodatage + confiance)
      ├─ edl.json                         (décisions de montage ; contient "validated_at")
      ├─ sous-titres.srt
      └─ exports/  video-16x9.mp4  video-9x16.mp4  video-1x1.mp4
```

Pourquoi `data/addons` : même dossier que `local-ai/` (mini-IA) ; les binaires ne sont pas visibles ni modifiables par les outils de l'agent (`denyPaths`) ; on peut tout supprimer sans toucher aux vidéos de l'utilisateur.

### 3.3 Manifeste (épinglé dans le code de l'app)

Fichier `src/video/manifest.ts`, **dans le code** (même principe que `ENGINE_ASSETS`) : une mise à jour du module = une PR relue + une version de l'app. On évite un manifeste distant (risque : quelqu'un qui obtiendrait l'écriture sur le dépôt pourrait changer un binaire sans relecture).

```ts
export const VIDEO_ADDON = {
  id: 'video',
  version: '1.0.0',
  min_darwin: [22, 4],                          // macOS 13.3
  components: [
    { id: 'ffmpeg', license: 'GPL-3.0-or-later', source_url: '…', required: true,
      files: {
        'darwin-arm64': { url, sha256, size, archive: 'gz'|'tar.gz'|'zip', bins: ['ffmpeg','ffprobe'] },
        'darwin-x64'  : { … },
        'win32-x64'   : { … },
      } },
    { id: 'whisper', license: 'MIT', required: true, files: { /* 3 plateformes */ } },
    { id: 'fonts', license: 'OFL-1.1', required: true, files: { all: { … } } },
  ],
  models: [   // facultatifs, un seul requis
    { id: 'base-q5_1',  file: 'ggml-base-q5_1.bin',  size: ~60e6,  sha256, url: HF@révision, license: 'MIT', label_fr: 'Rapide' },
    { id: 'small-q5_1', file: 'ggml-small-q5_1.bin', size: ~190e6, sha256, url: HF@révision, license: 'MIT', label_fr: 'Équilibré (conseillé)' },
    { id: 'large-v3-turbo-q5_0', file: '…', size: ~574e6, … label_fr: 'Précis (ordinateur puissant)' },
  ],
} as const;
```

Règles : URL en **https**, hôtes autorisés limités à `github.com`, `objects.githubusercontent.com`, `huggingface.co`, `cdn-lfs*.huggingface.co` (liste testée par script) ; modèles Hugging Face épinglés à un **commit** (comme `BUILTIN_MODEL` pour Ministral) ; SHA-256 **calculés par nous** au moment de l'épinglage (script `scripts/pin-video-addon.ts` hors CI, qui télécharge et imprime les hash — pas de confiance aveugle dans une page tierce) ; tailles exactes (contrôle de complétude).

### 3.4 Où héberger

| Composant | Hébergement proposé (MVP) | Pourquoi |
|---|---|---|
| ffmpeg + ffprobe (mac arm64, mac Intel, Windows x64) | **URL directes du projet `eugeneware/ffmpeg-static`** (release `b6.1.1`, GitHub), épinglées par SHA-256. Tailles relevées : mac arm64 ≈ 46 Mo (19 Mo gzip), mac Intel ≈ 79 Mo (25 Mo gzip), Windows ≈ 83 Mo (30 Mo gzip), pour *chacun* de ffmpeg et ffprobe. Le README Windows cite libass, libx264, libfreetype → il fait bien les sous-titres incrustés. | Zéro CI à écrire pour le MVP. |
| whisper-cli **Windows x64** | Release officielle `ggml-org/whisper.cpp` (tag `b5907`, `whisper-bin-x64.zip`, ≈ 9 Mo, CPU) | existe déjà |
| whisper-cli **macOS arm64 et Intel** | **Compilé par un workflow dédié** `.github/workflows/addon-video.yml` (déclenchement manuel) et publié en **release `addon-video-1` du même dépôt** | `whisper.cpp` ne publie **pas** de binaire macOS en ligne de commande (seulement un `xcframework`). Intel sans Metal (`-DGGML_METAL=OFF`), arm64 avec Metal ; cible de déploiement 13.3 ; liaison statique. |
| Police sous-titres | même release `addon-video-1` (≈ 0,3–0,5 Mo) | Police libre (OFL) pour que `libass` n'ait pas besoin de fontconfig (absent/fragile sur Windows et dans un exécutable statique). |
| Modèles voix | **Hugging Face** `ggerganov/whisper.cpp`, épinglés au commit | évite de re-héberger 190 Mo ; licence MIT. Tailles relevées : base-q5_1 60 Mo, small-q5_1 190 Mo, medium-q5_0 539 Mo, large-v3-turbo-q5_0 574 Mo. |

Points d'attention hébergement :
- Le tag `addon-video-1` **ne doit pas** déclencher `release.yml` (qui écoute `v*`) et la release doit être créée avec `--latest=false` : la mention « Latest » de GitHub doit **rester sur l'app** (sinon la page « Releases » afficherait le module comme dernière version).
- Phase 4 (optionnelle) : remplacer ffmpeg-static par **notre propre ffmpeg minimal** compilé en CI (`--disable-everything` + décodeurs/encodeurs/filtres nécessaires, libx264 + libass) → ~15–30 Mo au lieu de ~45–80 Mo par plateforme, et maîtrise de la chaîne d'approvisionnement. Plus lourd à maintenir : à faire seulement si la taille gêne.
- Chaque asset publié reçoit une attestation de provenance (`actions/attest-build-provenance`, comme `release.yml`) et `SHA256SUMS.txt`.

### 3.5 Licences (à traiter sérieusement, pas un avis juridique)

- **App** : MIT (fichier `LICENSE`). Reste MIT : ffmpeg est un **exécutable séparé téléchargé par l'utilisateur** et lancé comme process (pas lié à l'app, pas distribué avec elle).
- **ffmpeg (build ffmpeg-static)** : GPL-3.0 (contient libx264/libx265 → GPL). Obligations en redistribuant (on redistribue en pointant vers l'upstream, puis, si on re-héberge, on redistribue nous-mêmes) : fournir le **texte de licence**, une **offre/lien vers le code source correspondant** (version exacte de ffmpeg + options de compilation), ne pas masquer l'origine. → Fichiers `LICENSES/` et `SOURCES.txt` dans le module, page « À propos du module » dans les Réglages (nom, version, licence, lien source), `docs/video.md` section Licences. **Alternative rejetée par défaut** : build LGPL (pas de libx264) → pas d'encodeur H.264 logiciel universel (seulement matériel : VideoToolbox/NVENC/AMF), donc export non fiable sur toutes les machines.
- **whisper.cpp** : MIT. **Modèles Whisper (poids OpenAI)** : MIT. Mention dans NOTICE.
- **Police** : choisir une police OFL (ex. Noto Sans, Inter) ; joindre la licence.
- **Contenu de l'utilisateur** : aucune donnée n'est envoyée sauf mode API choisi (§6.3).
- À faire avant publication : relecture de la licence exacte des binaires épinglés (README fourni avec ffmpeg-static) et vérification de `ffmpeg -L`/`-buildconf` dans l'étape d'épinglage.

### 3.6 Installation (algorithme)

1. `GET /app/video-addon` → `view()` : état (`not_installed | downloading | extracting | ready | error | unsupported`), taille à télécharger, espace disque libre, plateforme, modèle conseillé.
2. Contrôles avant : plateforme supportée (3 clés), macOS ≥ 13.3, **espace libre ≥ 2 × taille** (`fs.statfs`, à vérifier avec Bun 1.4 ; sinon repli sur « on tente et on explique l'échec »), pas de téléchargement déjà en cours.
3. Pour chaque composant manquant : `downloadFile(url, dest, {sha256, size, signal, onProgress})` (reprise et vérification déjà gérées) → extraction dans un dossier **temporaire** `<version>.tmp` → **protection zip-slip** (refuser toute entrée avec `..` ou chemin absolu ; vérifier avec `tar -tf`/liste avant extraction) → vérification que les binaires attendus existent → `chmod 755` → **renommage atomique** `<version>.tmp` → `<version>`.
4. Auto-test : `ffmpeg -version`, `ffmpeg -filters` doit contenir `subtitles`, `silencedetect`, `concat` ; `whisper-cli --help` ; mini-test de 3 s synthétique (voir §7.9). Échec → état `error` avec message clair (« Ce module ne démarre pas sur cet ordinateur ») et **rien n'est laissé à moitié installé**.
5. Écriture de `addon.json` (version, sha256 des binaires, date). Progression : `{phase:'ffmpeg'|'whisper'|'fonts'|'model', received, total}` + pourcentage global pondéré par la taille.
6. macOS : un fichier écrit par notre process (pas par un navigateur) n'a pas l'attribut de quarantaine, donc pas d'avertissement Gatekeeper ; en revanche **les binaires arm64 doivent être signés (même ad hoc)** sinon macOS les tue → vérifier `codesign -v` dans l'auto-test de CI et au spike (§12, phase 0).
7. Désinstallation : `POST /app/video-addon/remove {keep_models}` supprime `addons/video/<version>` (+ modèles si demandé). Les vidéos, transcriptions et exports de l'utilisateur **ne sont jamais supprimés**. Idempotent.
8. Mise à jour : si la version du manifeste > version installée → carte « Une mise à jour du module est disponible (x Mo) » ; on installe côté à côté puis on bascule. Les modèles ne sont pas retéléchargés.

### 3.7 Détail des textes (brouillons FR, tutoiement, ton calme)

Carte dans la discussion (déclenchée quand une vidéo est déposée et que le module manque) :

> **Monter ta vidéo, c'est possible 🎬**
> Pour ça, j'ai besoin d'un petit module qui reste sur ton ordinateur. Il sert à couper la vidéo et à écrire ce qui est dit.
> Il pèse **environ 250 Mo** (tu peux choisir une version plus légère de 120 Mo, un peu moins précise). Tu ne le télécharges qu'une fois, et tu peux le supprimer quand tu veux.
> Ta vidéo ne quitte pas ton ordinateur.
> [ Télécharger le module ]  [ Plus tard ]  — *Voir ce qui est téléchargé*

Détail repliable « Voir ce qui est téléchargé » : liste des composants, tailles, licences, liens sources.

Pendant le téléchargement : « Je télécharge le module… 42 % (105 Mo sur 250 Mo). Tu peux continuer à discuter. » + [ Arrêter ] (reprise possible : « Reprendre le téléchargement »).
Terminé : « C'est prêt ✓ Je peux maintenant écouter ta vidéo et te proposer un montage. »
Erreurs : « Il n'y a pas assez de place sur ton disque : il faut 500 Mo libres (il en reste 310 Mo). » / « Le téléchargement a été coupé. Je peux reprendre là où il s'est arrêté. » / « Ce module ne peut pas tourner sur cet ordinateur : il faut macOS 13.3 ou plus récent. » / « Le fichier téléchargé ne correspond pas à ce qui était attendu, je l'ai supprimé par sécurité. Réessaie. »
Réglages → **Montage vidéo** : interrupteur « Activer le montage vidéo », état, taille occupée (« 412 Mo »), boutons [ Télécharger ] [ Supprimer le module ] [ Supprimer aussi les modèles de voix ], choix du modèle de voix (Rapide / Équilibré / Précis) avec tailles, et « À propos » (licences).
Version anglaise : mêmes clés `video.*` dans `i18n.en` (« Video editing », « module », « Download the module (≈ 250 MB) »…). Règle du script : même nombre de clés FR et EN.

---

## 4. Dépôt d'une vidéo et projets

### 4.1 Types acceptés
Vidéo : `.mp4 .mov .m4v .webm .mkv .avi` ; audio seul : `.mp3 .wav .m4a .ogg` (transcription/sous-titres sans rendu vidéo). Vérification par **sondage ffprobe** (pas seulement l'extension).

### 4.2 Taille et durée
MVP : 4 Go, 60 min. Au-delà de 20 min sur une machine lente : avertissement avec estimation (« La transcription prendra environ 25 minutes sur cet ordinateur. Continuer ? »).

### 4.3 Projets
Un **projet** = un dossier `Montage/<slug>/` (slug issu du nom de fichier, via la même assainie que `sanitizeUploadName`). L'identifiant est stable et lié à la discussion (donc à l'agent) via un petit `project.json` : `{id, agent_id, conv_id, source, created_at}`. Un agent peut avoir plusieurs projets ; la discussion reprend le plus récent.

### 4.4 Nouvelle route d'upload en flux
`POST /video/upload?name=<nom>&agent=<id>` — corps **octets bruts** (`Content-Type: application/octet-stream`), `requireCsrf` (en-tête `x-csrf-token`, le `fetch` du navigateur sait envoyer un `File` en flux), écriture en flux dans `Montage/<slug>/source.<ext>.part` puis renommage ; refus si > limite (compteur d'octets, coupe la connexion), si disque insuffisant, ou si le nom est suspect ; calcul SHA-256 à la volée ; réponse `{project_id, bytes, sha256}`. Ne passe **pas** par `express.json`. Le message de chat reçoit une pièce jointe « 🎬 nom.mp4 (412 Mo) » (référence), pas le contenu.
Bouton « 🎬 Ajouter une vidéo » à côté du 📎, et glisser-déposer. Les petits fichiers audio/vidéo (< 20 Mo) pourraient emprunter l'ancien chemin, mais **un seul chemin pour les vidéos** est plus simple à tester.

### 4.5 Aperçu et lecture
`GET /video/projects/:id/media/:kind` (`source|proxy|export:<nom>`) via `res.sendFile` (Express gère les requêtes **Range** → lecture/avance dans `<video>`). Garde de chemin (le fichier doit être dans `Montage/<id>/`), `Content-Security-Policy: sandbox; default-src 'none'` comme les autres routes de fichiers, `X-Content-Type-Options: nosniff`. Le cookie `aa_session` suffit en mode jeton.
**Proxy** : si le codec n'est pas lisible dans la fenêtre (HEVC/MOV d'iPhone sous WebView2, MKV…), génération d'un proxy 540p H.264 (recette §7.5). Dans tous les cas on joue le proxy dans l'éditeur (rapide et léger), le rendu final repart de la **source**.

---

## 5. Outils de l'agent

### 5.1 Enregistrement (comment, et pourquoi comme ça)

Dans ce dépôt, les outils sont une liste statique `defaultTools()` (`src/tools.ts`), filtrée par `toolsForAllowlist(profile.tools)` dans `harness.ts`. Les compteurs et exports sont figés par les scripts (§1.2-3). Proposition :

- **1 outil permanent** dans `defaultTools()` : `video_addon` (catégorie `read`). Il répond « module installé ? », et si non, **ne télécharge rien** : il renvoie à l'agent la phrase à dire et **déclenche l'affichage de la carte d'installation** dans l'interface (événement `addon_offer` dans le flux de la tâche). C'est l'utilisateur qui clique.
- **Outils de montage** (`video_probe`, `video_transcribe`, …) : définis dans `src/video/tools.ts`, **ajoutés à la liste de l'agent seulement si le module est installé** (fonction `extraTools(stateDir)` appelée là où `toolsForAllowlist` est utilisé : `harness.ts` l.1394 et l.1778). Un agent dont la liste d'outils est restreinte reçoit les outils vidéo si **`video_addon`** est dans sa liste. Effet : pas de surcoût de prompt pour ceux qui n'utilisent pas la vidéo, et **`orchestrator/tools.json` + compteur passent de 46 à 47**, pas de 46 à 54.
- Dans `TOOL_GROUPS` (page chat) : un groupe « Vidéo » avec `video_addon` ; mise à jour de `check-agent-ui.ts` si besoin.
- Permissions (`permissions.yaml`, valeurs par défaut) : `video_addon: allow`, `video_probe: allow`, `video_transcribe: allow` (local) / `ask` (mode API, car l'audio quitte l'ordinateur), `video_plan_write: allow`, `video_render: ask` (+ validation utilisateur, §5.4), `video_export_subtitles: allow`.
- Skill intégré `skills/montage-video/SKILL.md` (+ `bun run skills:export`) : explique à l'agent le déroulé, les règles (jamais de rendu sans validation, parler simplement, « tu ») et le format du plan.

### 5.2 Catalogue des outils (noms, entrées, sorties)

Tous prennent un `project` (identifiant) ou un `path` relatif à l'espace de travail ; les chemins sont résolus par les fonctions existantes (refus de tout ce qui sort de l'espace de travail).

| Outil | Catégorie | Entrées | Sortie (texte court pour le modèle) |
|---|---|---|---|
| `video_addon` | read | `{}` | `{installed, version, ready, models:[…], hint}` ; si absent : message type « Dis à l'utilisateur… » + offre d'installation |
| `video_probe` | read | `{path}` | `{project, duration_s, width, height, fps, rotation, video_codec, audio_codec, has_audio, size_bytes, playable_in_app}` |
| `video_transcribe` | read (local) / network (API) | `{project, language: 'auto'|'fr'|'en'|…, engine: 'local'|'api', model?: 'base-q5_1'|'small-q5_1'|…, keep_fillers?: bool}` | lance une **tâche** ; renvoie `{job_id, eta_s}` puis, une fois finie, un **résumé** : durée, langue détectée, nb de mots, nb de silences > 0,6 s, fichier `transcript.json` |
| `video_transcript_read` | read | `{project, from_s?, to_s?, max_chars?}` | texte avec **marqueurs de phrase** `[s12 00:01:23] …` (pagination : un transcript d'1 h ≈ 15 000 jetons, donc jamais tout d'un coup) |
| `video_analyze` | read | `{project, noise_db: -30, min_silence_s: 0.6, fillers: ['euh','hum','ben',…]}` | silences détectés (ffmpeg `silencedetect`) + hésitations repérées dans le texte ; liste de **suggestions** `[{id, type:'silence'|'filler'|'repeat', start, end, saved_s}]` |
| `video_plan_write` | write | `{project, title, segments:[{id, start, end, keep, reason}], suggestions_accepted?:[ids], subtitles:{mode:'none'|'srt'|'burn', style?}, outputs:['16:9','9:16','1:1']}` | **valide** le plan (bornes, ordre, chevauchements) → écrit `edl.json` en état `proposed` ; renvoie « Durée : 8 min 12 → 5 min 40 (−2 min 32), 14 coupes » |
| `video_plan_show` | read | `{project}` | le plan lisible (pour que l'agent le résume à l'utilisateur) |
| `video_export_subtitles` | write | `{project, format:'srt'|'vtt', retime: true}` | écrit `sous-titres.srt` **recalé sur les coupes** ; renvoie le chemin |
| `video_render` | write | `{project, preset:'16:9'|'9:16'|'1:1', subtitles:'none'|'srt'|'burn', quality:'fast'|'good', name?}` | **refusé** (`ToolError`) si `edl.validated_at` est vide ou si le plan a changé depuis ; sinon lance une **tâche** de rendu ; renvoie `{job_id}` puis le chemin de l'export |
| `video_job_status` | read | `{job_id}` | `{state, percent, eta_s, message, result?}` |
| `video_job_cancel` | write | `{job_id}` | annule (tue le process) |

Remarques :
- L'appel d'un outil de tâche **attend jusqu'à 90 s** puis rend la main avec `job_id` (la boucle de l'agent n'est pas bloquée ; limite de 600 s respectée). Le suivi détaillé est dans l'interface (carte de progression) : l'agent n'a pas à « sonder » en boucle (budget de pas préservé).
- **Aucun outil de publication** (pas d'envoi, pas de TikTok/YouTube/X). Les exports restent dans `Montage/<projet>/exports/`. Le menu ⋯ de l'agent a déjà « Ouvrir le dossier ».
- `video_render` ne peut **pas** écrire `validated_at` : seule la route `POST /video/projects/:id/validate` (CSRF, déclenchée par le bouton) le fait, avec un **hachage du plan** (`plan_sha256`) ; tout changement du plan par l'agent invalide la validation.

### 5.3 Tâches de fond (`src/video/jobs.ts`)
Une file en mémoire + fichier `jobs.json` dans le projet : `{id, kind:'probe'|'transcribe'|'proxy'|'render', state, percent, started_at, pid, log_tail}` ; **1 tâche lourde à la fois** (transcription et rendu se disputeraient le CPU) ; annulation (arrêt propre puis kill) ; nettoyage au démarrage des process restés (même idée que `killStale()` de `LlamaServer`) ; à la fermeture de l'app, on arrête les enfants (`process.once('exit')`). Progression : pour ffmpeg `-progress pipe:1 -nostats` (champ `out_time_us` / durée totale) ; pour whisper `--print-progress` (ligne `progress = NN%`). Journal tronqué passé dans `redactText`.
**Reprise** : la transcription est découpée en **tranches de 5 min** (avec 2 s de recouvrement dédoublonné) ; une tranche finie est conservée dans `transcript.part-N.json`. Si l'app est fermée ou plante, la reprise ne refait que les tranches manquantes.

### 5.4 Garde-fous (résumé)
1. Pas de rendu sans `validated_at` + `plan_sha256` identique. 2. Pas de publication. 3. Audio vers l'API seulement si `engine:'api'` **et** accord de l'utilisateur (carte) ; la vidéo ne part jamais. 4. Chemins confinés. 5. Process sans shell, `-protocol_whitelist file,pipe` (ffmpeg ne suit aucune URL/playlist : une vidéo piégée type HLS/concat ne peut pas lire un autre fichier ni appeler le réseau), environnement passé dans `scrubbedEnv()`. 6. Aucune clé sur la ligne de commande ni dans les journaux (la clé API ne sert qu'à l'en-tête HTTP côté serveur, via le gestionnaire de clés existant ; tests avec **fausses clés**, jamais `AA_TEST_API_KEY`).

---

## 6. Transcription

### 6.1 Choix par défaut : **local, whisper.cpp**
- Binaire `whisper-cli`. Audio d'entrée : WAV 16 kHz mono 16 bits (`ffmpeg -vn -ac 1 -ar 16000 -c:a pcm_s16le`) : testé ici.
- Options visées (à confirmer au spike, les noms exacts varient selon la version) : `-m <modèle> -f audio.wav -l <fr|auto> -t <threads> --output-json-full` (mots/jetons avec décalages) ou `-ml 1 --split-on-word` ; `--print-progress` ; **sans** traduction ; option `--prompt "Euh, hum, ben, alors, du coup,"` pour que Whisper **garde** les hésitations (il a tendance à les supprimer) ; `--vad` (détection de voix Silero, si disponible dans la version épinglée) pour réduire les « hallucinations » sur silence/musique.
- Résultat normalisé dans `transcript.json` : `{language, duration, model, words:[{i, w, s, e, p}], sentences:[{id, s, e, from_word, to_word}]}`. Les phrases sont reconstruites (ponctuation + pauses > 0,7 s) pour que « supprimer une phrase » ait un sens.
- Précision des horodatages mot à mot : ±100 à 300 ms ; on compense (§7.2 : marges et aimantation sur les silences).

### 6.2 Modèles (tailles relevées sur Hugging Face)
| Modèle | Taille | Usage conseillé |
|---|---|---|
| `base-q5_1` | ~60 Mo | Mac Intel ancien, 4 cœurs ou moins, ou « je veux vite » (français correct sur voix claire, erreurs sur noms propres) |
| `small-q5_1` | ~190 Mo | **Défaut conseillé** : bon compromis pour le français |
| `large-v3-turbo-q5_0` | ~574 Mo | Mac Apple Silicon ou PC ≥ 16 Go de RAM (précis) ; lent sur Intel |
Les modèles `.en` (anglais seul) sont exclus (l'app est FR/EN avec auto-détection).

### 6.3 Mode API (alternative, Phase 3)
- Fournisseurs de l'app qui exposent `/audio/transcriptions` en format compatible OpenAI : **OpenAI** (`whisper-1`, `verbose_json` + `timestamp_granularities: ['word']`) et **Groq** (`whisper-large-v3-turbo`). **Gemini et OpenRouter** : pas d'horodatage mot à mot fiable → non proposés pour la coupe au mot (`audio_transcribe` existant reste utilisable pour du texte seul).
- On envoie l'**audio seulement** (AAC mono 24–48 kb/s, ≈ 0,3–0,4 Mo/min), découpé en morceaux < 24 Mo (limite usuelle des API : 25 Mo) avec recouvrement de 2 s, puis recollé.
- Avant le 1er envoi : carte claire « Ta voix (pas ta vidéo) sera envoyée à *Groq*. Ça peut coûter quelques centimes. [ Envoyer ] [ Garder en local ] ». Coût indicatif à vérifier au moment de l'implémentation (ordre de grandeur de quelques millièmes de dollar par minute chez OpenAI ; gratuit dans certains quotas Groq).
- Réutilise `KeyRouter`/le gestionnaire de clés existant (jamais de lecture directe de variables d'environnement, jamais de journalisation de l'en-tête).

### 6.4 Vieux Mac Intel : stratégie de lenteur
1. **Compilation x64 sans dépendre d'instructions trop récentes** (AVX2 comme minimum, valable pour tout Mac Intel capable de macOS 13.3 ; vérifié au spike) avec Accelerate ; `-DGGML_NATIVE=OFF`.
2. **Mesure à l'installation** : transcrire un échantillon de 20 s (fourni sous forme d'audio de test embarqué dans le module, ~300 Ko) → facteur de vitesse `x` = durée audio / temps de calcul. Affiché et mémorisé.
3. **Choix automatique du modèle** : x ≥ 3 → petit (`small`) ; 1 ≤ x < 3 → `base` ; x < 1 → `base` + proposition du mode API, avec le message « Sur cet ordinateur, écouter 10 minutes de vidéo prendrait environ 15 minutes. Tu peux continuer, ou envoyer seulement la voix à un service en ligne (plus rapide). »
4. **Progression visible, annulation, reprise par tranches** (§5.3) ; **avertissement avant** une longue transcription ; tâche en arrière-plan (l'utilisateur continue à discuter).
5. Priorité de process basse (`nice`/classe de priorité Windows) pour que l'ordinateur reste utilisable ; threads = `max(2, cœurs − 1)`.
6. Ordres de grandeur que je **n'ai pas mesurés** (à mesurer au spike, ne pas annoncer à l'utilisateur avant) : sur CPU récent, base ≈ 5–10× le temps réel, small ≈ 2–4× ; sur un vieux portable Intel 2 cœurs, probablement < 1× pour small.

---

## 7. Recettes ffmpeg

Toutes lancées en **tableau d'arguments** (jamais en chaîne passée à un shell), `cwd` = dossier du projet (chemins relatifs courts → pas de souci de `C:\` dans les filtres), `-hide_banner -nostdin -y -protocol_whitelist file,pipe`.

### 7.1 Sondage
`ffprobe -v error -print_format json -show_format -show_streams source.mp4` → durée, dimensions, fps (`r_frame_rate`/`avg_frame_rate`), rotation (`side_data`/`tags`), codecs, présence d'audio.

### 7.2 Audio pour la transcription
- Local : `ffmpeg -i source.mp4 -vn -ac 1 -ar 16000 -c:a pcm_s16le audio.wav` (**testé**).
- API : `ffmpeg -i source.mp4 -vn -ac 1 -ar 16000 -c:a aac -b:a 48k -f segment -segment_time 600 -reset_timestamps 1 part-%03d.m4a` (AAC natif, présent dans tous les builds).

### 7.3 Détection des silences
`ffmpeg -i source.mp4 -af silencedetect=noise=-30dB:d=0.6 -f null -` → parser `silence_start`, `silence_end`, `silence_duration` sur stderr. Seuil adaptable (bruit de fond) : estimer le bruit avec `astats`/`volumedetect` puis seuil = bruit + 8 dB.

### 7.4 Des mots supprimés aux plages gardées (`src/video/edl.ts`, fonction pure)
1. Ensemble des mots marqués « coupés » (par l'agent ou par l'utilisateur).
2. Plages coupées = suites de mots coupés contigus ; **ajouter les silences adjacents** (un silence entre deux coupes disparaît avec elles).
3. **Marges** : début de plage gardée −80 ms, fin +120 ms ; **aimantation** : si une frontière est à moins de 150 ms d'un silence détecté, on la place au milieu de ce silence (évite de couper une consonne).
4. **Fusion** des trous < 250 ms ; **plafond de 300 segments** (au-delà, fusion des plus petits trous).
5. Les plages gardées → `segments:[{start,end}]`, avec le **tableau de correspondance** ancien temps → nouveau temps (sert à recaler les sous-titres et à l'aperçu).

### 7.5 Rendu (assemblage précis, ré-encodage)
Script de filtres écrit dans un fichier (`-filter_complex_script graph.txt` : pas de limite de longueur de ligne de commande, indispensable avec des dizaines de coupes). Par segment :
```
[0:v]trim=start=S:end=E,setpts=PTS-STARTPTS[vN];
[0:a]atrim=start=S:end=E,asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st=(E-S-0.02):d=0.02[aN];
… [v0][a0][v1][a1]…concat=n=N:v=1:a=1[vc][ac]
```
(micro-fondus de 20 ms : pas de « clic » aux raccords.) Sans sous-titres incrustés, le chemin le plus simple suffit.
Encodage commun : `-c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart` et, pour les vidéos de téléphone à fréquence variable, `-fps_mode cfr -r <fps>`. Qualité « rapide » : `-preset ultrafast -crf 25`. Option accélération matérielle (Phase 4) : `h264_videotoolbox` (macOS), `h264_nvenc`/`h264_qsv`/`h264_amf` (Windows) avec repli logiciel.
Cas particulier : **sans aucune coupe** et sans recadrage, simple copie de flux possible, mais on garde le ré-encodage pour la cohérence MVP.
*Testé ici* : 2 segments (0,5–3,0 et 6,0–10,0) + 9:16 + sous-titres → 1080×1920, 6,47 s vidéo / 6,5 s audio, code retour 0.

### 7.6 Formats de sortie (ajoutés après `concat`)
| Format | Taille | Filtre |
|---|---|---|
| **16:9** | 1920×1080 | `scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black` |
| **9:16** (TikTok/Reels) | 1080×1920 | *Recadrage centré* : `crop=ih*9/16:ih,scale=1080:1920`. *Fond flou* (« tout le plan visible », **testé**) : `split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:5[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`. Choix par défaut : **fond flou** (ne coupe jamais personne). Suivi du visage = hors périmètre. |
| **1:1** | 1080×1080 | `crop=min(iw\,ih):min(iw\,ih),scale=1080:1080` (ou fond flou) |
Les sources déjà verticales (iPhone) sont détectées au sondage (rotation) : `ffmpeg` applique la rotation tout seul.

### 7.7 Sous-titres
- **SRT** : généré en TypeScript depuis le transcript **après** application de la table de correspondance (§7.4). Règles : 2 lignes max, ≤ 42 caractères/ligne (≤ 28 pour 9:16), 1 à 6 s par bloc, coupe aux frontières de phrase/virgule.
- **Incrustés** : `subtitles=sous-titres.srt:fontsdir=fonts:force_style='FontName=Noto Sans,Bold=1,FontSize=18,PrimaryColour=&HFFFFFF&,OutlineColour=&H000000&,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=60'` (**testé** sans `fontsdir`). Taille et marge dépendent du format (9:16 : plus grand, plus haut, en évitant le bas de l'interface TikTok). `fontsdir` pointe sur la police du module → pas de fontconfig. Le fichier SRT est copié dans le dossier temporaire du rendu et référencé en **chemin relatif** (contourne l'échappement de `C:`).
- Phase 3+ : style « mots qui s'allument » (ASS avec `\k`) pour 9:16.
- Échappement : le texte des sous-titres vient de la transcription (donc d'un contenu non fiable) : il est écrit dans un **fichier**, jamais dans une ligne de commande ; neutralisation des balises ASS (`{\…}`).

### 7.8 Aperçu léger (proxy) et vignettes
- Proxy : `ffmpeg -i source.mp4 -vf scale=-2:540 -c:v libx264 -preset ultrafast -crf 28 -c:a aac -b:a 96k -movflags +faststart proxy.mp4`.
- Vignettes/planche : `-ss <t> -frames:v 1 -vf scale=320:-2 vignette.jpg`.
- Normalisation du volume (option, Phase 4) : `loudnorm=I=-16:TP=-1.5:LRA=11`.

### 7.9 Auto-test du module (installation et CI)
Vidéo synthétique de 3 s (`testsrc` + `sine`), une coupe, un rendu 9:16 avec sous-titres, vérification de la durée par ffprobe (tolérance ±0,2 s) ; vérification que les filtres `subtitles`, `silencedetect`, `concat`, `crop`, `boxblur`, `afade` existent.

---

## 8. Interface

### 8.1 Dans la discussion (MVP)
- Bouton « 🎬 Ajouter une vidéo » + glisser-déposer (avec bouton de repli, cf. §1.2-5).
- **Carte d'installation** (§3.7) si le module manque.
- **Carte de progression** : « J'écoute ta vidéo… 37 % — reste ≈ 6 min [ Arrêter ] ».
- **Carte « Plan de montage »** (rendue à partir de `edl.json`) : titre proposé, durée avant → après, **liste des coupes** (« 00:12 → 00:15 · silence », « 01:03 → 01:05 · hésitation : “euh, enfin…” »), 3 choix de format (cases), sous-titres (aucun / fichier / incrustés). Boutons : [ **Valider ce montage** ] [ Demander des changements ] — le second renvoie le texte à l'agent. Après validation : « Je lance le rendu… » puis lien « Voir la vidéo » / « Ouvrir le dossier ».

### 8.2 Éditeur de texte (Phase 2) — page `/video/<projet>`
Page séparée, rendue par `src/ui/video-page.ts` (patron `whatsapp-page.ts`), même thème calme (jour/nuit).
- **Colonne gauche** : lecteur (`<video>` sur le proxy), barre de temps avec **bandes grisées pour les parties coupées**, sous-titres de prévisualisation en superposition.
- **Colonne droite** : le **texte** en paragraphes (une phrase = une ligne cliquable ; chaque mot cliquable → place la lecture à cet endroit ; mot en cours surligné). Sélection → touche **Suppr** ou bouton « Couper » → texte **barré** (rien n'est détruit ; « Rétablir », annuler/refaire Ctrl+Z). Les silences apparaissent comme des pastilles « ⏸ 2,3 s » à couper en un clic. Les **suggestions de l'agent** sont surlignées (couleur différente) avec « Tout accepter / Voir une par une ».
- **Aperçu des coupes sans rendu** : le lecteur **saute** automatiquement les plages coupées (écoute de `timeupdate`/`requestVideoFrameCallback`, saut vers la prochaine plage gardée). Donne un aperçu fidèle à ~100 ms près, sans calcul.
- **Bandeau du bas** : durée « 8:12 → 5:40 », format (3 grandes cartes : *Horizontal 16:9*, *Vertical 9:16 (TikTok)*, *Carré 1:1*), sous-titres (Aucun / Fichier .srt / Incrustés), bouton **Valider et exporter**.
- Sauvegarde automatique (debounce 800 ms) via `POST /video/projects/:id/edl` (CSRF). Tout se fait au clavier ; contrastes AA ; `prefers-reduced-motion` respecté (le fichier `check-agent-ui` le vérifie déjà pour l'icône).
- Longs transcripts : rendu **virtualisé** (fenêtre glissante) au-delà de ~5 000 mots.

### 8.3 Réglages → Montage vidéo
Carte `#video` (patron `#localai`) : statut, taille, modèles, speed-test (« Tester la vitesse »), supprimer, « À propos / licences ».

### 8.4 Clés i18n
Préfixe `video.*` (environ 60–80 clés), ajoutées à `i18n.en` **et** `i18n.fr` (le script impose le même nombre de clés). Tutoiement en français. Mots à éviter côté débutant : *ffmpeg*, *whisper*, *EDL*, *SHA* (réservés au bloc « détails »).

---

## 9. Routes serveur (toutes les écritures : `requireCsrf`)

| Route | Rôle |
|---|---|
| `GET /app/video-addon` | état du module (patron `/app/local-orchestrator`) |
| `POST /app/video-addon/install` `{model}` | lance l'installation en arrière-plan |
| `POST /app/video-addon/cancel` | arrête le téléchargement |
| `POST /app/video-addon/remove` `{keep_models}` | désinstalle |
| `POST /app/video-addon/test` | auto-test + mesure de vitesse |
| `POST /video/upload?name=&agent=` | dépôt en flux (§4.4) |
| `GET /video/projects`, `GET /video/projects/:id` | liste / détail (transcript, plan, tâches) |
| `POST /video/projects/:id/edl` | l'éditeur enregistre le plan |
| `POST /video/projects/:id/validate` | **validation utilisateur** (pose `validated_at` + `plan_sha256`) |
| `POST /video/projects/:id/transcribe`, `/render`, `/proxy` | lance une tâche (même code que les outils) |
| `GET /video/jobs/:id`, `POST /video/jobs/:id/cancel` | suivi / annulation |
| `GET /video/projects/:id/media/:kind` | lecture avec Range |
Ajouter aussi `/video` (page) à la liste des pages HTML (comme `/whatsapp`) et à `isPublicPath` si nécessaire pour qu'elle s'affiche avant l'authentification (les données restent protégées).

---

## 10. Fichiers à créer / modifier

**Créer**
- `src/downloads.ts` — extraction **sans changement de comportement** de `downloadFile`, `sha256File`, `EngineError`, extraction d'archive sécurisée (zip-slip) ; `local-engine.ts` les ré-exporte (aucune régression pour la mini-IA).
- `src/video/manifest.ts`, `addon.ts`, `jobs.ts`, `ffmpeg.ts`, `whisper.ts`, `edl.ts`, `srt.ts`, `tools.ts`, `routes.ts`, `projects.ts`.
- `src/ui/video-page.ts` (page éditeur + carte Réglages + carte chat), éventuellement `src/ui/video-i18n.ts` (clés `video.*` fusionnées dans `render.ts`, pour ne pas toucher au gros JSON).
- `skills/montage-video/SKILL.md` (+ régénération de `src/builtin-skills.ts`).
- `scripts/check-video-addon.ts`, `check-video-edl.ts`, `check-video-tools.ts`, `check-video-ui.ts`, `pin-video-addon.ts` (outil de mainteneur), `e2e-video.ts` (hors `lint`).
- `.github/workflows/addon-video.yml` (compilation `whisper-cli` macOS, empaquetage police + licences, release `addon-video-N` non « Latest », attestations).
- `docs/video.md` (FR/EN, même présentation que `docs/orchestrator.md`), ligne dans `docs/README.md`, `docs/tools.md`, `docs/getting-started.md`, `docs/changelog.md`, `docs/security.md` (process enfant, upload).
- `fixtures/video/` (petits fichiers : transcript JSON whisper de référence, sortie `silencedetect`, etc.).

**Modifier**
- `src/server.ts` (monter les routes, page `/video`), `src/harness.ts` (instancier `VideoAddon`, fournir `extraTools` aux deux endroits qui appellent `toolsForAllowlist`, événement d'offre d'installation), `src/tools.ts` (outil `video_addon`), `src/types.ts` (contexte d'outil : accès au module), `src/ui/render.ts` (carte Réglages, bouton chat), `src/ui/assets.json` (au minimum : bouton « Ajouter une vidéo », carte de chat, clé du groupe d'outils — le moins possible dans ce fichier généré), `permissions.yaml`, `package.json` (chaîne `check`), `scripts/check-orchestrator-tools.ts` (46 → 47) + `orchestrator/tools.json` (`bun run orchestrator:tools`), `scripts/check-agent-ui.ts` (si groupe d'outils), `scripts/check-builtin-skills.ts` (liste des skills), `src-tauri/tauri.conf.json` (**seulement** `dragDropEnabled` si le test Windows l'exige), `.github/workflows/ci.yml` (job e2e vidéo optionnel).
- **Ne pas modifier** : `release.yml` (l'app reste identique, les binaires du module n'entrent pas dans l'app), `src-tauri/binaries`, PR #62, issues #53–#61.

---

## 11. Scripts de contrôle (à ajouter à `bun run check`)

1. **`check-video-addon.ts`** — manifeste : 3 plateformes pour chaque composant ; URL https sur hôtes autorisés ; SHA-256 de 64 caractères hexadécimaux ; tailles > 0 ; licences renseignées ; au moins un modèle ; `min_darwin` ; installation avec **faux `fetch`** (reprise après coupure, SHA incorrect → fichier supprimé, taille incorrecte), **zip-slip** refusé, désinstallation idempotente, espace disque insuffisant, plateforme/macOS non supportés.
2. **`check-video-edl.ts`** — fonctions pures : mots coupés → plages (marges, aimantation sur silences, fusion, plafond 300), validation de plan (chevauchement, bornes, ordre), recalage SRT (exemples « d'or » comparés mot à mot), parseur `silencedetect`, parseur JSON de whisper (fichier de référence), parseur de progression, **constructeurs d'arguments ffmpeg** (comparaison à des chaînes de référence par format ; chemins avec espaces, accents, `C:\`, apostrophes ; texte hostile dans les sous-titres), `filter_complex_script` de 1, 2 et 300 segments.
3. **`check-video-tools.ts`** — les outils existent avec des schémas valides ; `video_render` **refuse** sans validation et après modification du plan ; refus des chemins hors espace de travail et des URL ; chemin API avec `fetch` simulé et **fausse clé** (`sk-test…` jamais réelle) : la clé n'apparaît **ni** dans les arguments de process, **ni** dans les journaux, **ni** dans les erreurs (`redactText`) ; `video_addon` ne télécharge rien.
4. **`check-video-ui.ts`** — clés `video.*` identiques en FR/EN, le français tutoie (`Tu`/`ton`), les identifiants d'interface attendus existent, la page ne charge aucune ressource externe, le bouton de validation appelle bien la route `/validate` avec le jeton CSRF.
5. **`e2e-video.ts`** (hors `lint`, job CI séparé, déclenché par chemin ou manuel) : génère une vidéo de test (`testsrc` + `sine`), transcrit avec un **transcript simulé**, applique des coupes, rend 3 formats, vérifie durée/dimensions par ffprobe ; matrice **ubuntu / windows-latest / macos-15-intel / macos-latest** pour détecter les différences (échappement de chemins, filtres manquants).
6. Mise à jour des scripts existants listés au §10 (compteur d'outils, groupes d'outils, skills).

---

## 12. Phases, jalons et efforts (jours de travail concentré, avec relecture)

| Phase | Contenu | Livrable testable | Effort |
|---|---|---|---|
| **0 — Spike** | Valider sur les 3 plateformes : filtres présents dans les builds ffmpeg-static épinglés (`subtitles`, `silencedetect`…), signature/lancement des binaires (`codesign`), compilation `whisper-cli` macOS arm64 + Intel en CI, format JSON exact, options de mots horodatés, vitesse mesurée (base/small) sur Intel (runner) et Windows ; calcul des SHA-256 ; décision licences ; test du glisser-déposer dans la fenêtre Tauri Windows | note de 1 page + manifeste pré-rempli | **1–2 j** |
| **1 — MVP « dans la discussion »** | extraction `downloads.ts` ; manifeste + installation/désinstallation + carte Réglages + carte de chat ; route d'upload en flux ; sondage ; tâches de fond ; transcription locale (modèle conseillé automatiquement) ; `transcript.json` ; outils `video_addon/probe/transcribe/transcript_read/analyze/plan_write/plan_show/export_subtitles/render/job_*` ; validation par bouton ; rendu **16:9** + export **SRT** ; skill ; docs FR/EN ; scripts de contrôle ; workflow `addon-video.yml` | Je dépose une vidéo → module proposé → l'agent transcrit → propose des coupes (silences, « euh ») → je valide → vidéo 16:9 coupée + .srt dans `Montage/` | **7–9 j** |
| **2 — Éditeur de texte + aperçu** | page `/video/<projet>` ; transcript cliquable ; couper/rétablir/annuler ; saut automatique des coupes ; proxy ; suggestions surlignées ; sauvegarde auto ; virtualisation | Je supprime une phrase dans le texte, je vois la lecture la sauter, j'exporte | **5–7 j** |
| **3 — Formats et sous-titres incrustés + API** | 9:16 (fond flou / recadrage), 1:1 ; sous-titres incrustés (police du module, styles) ; mode API (OpenAI/Groq) avec carte de confirmation ; choix du modèle + mesure de vitesse + recommandation | 3 formats, sous-titres incrustés, transcription en ligne optionnelle | **4–5 j** |
| **4 — Finitions** | accélération matérielle ; normalisation du volume ; mise à jour du module ; ffmpeg minimal maison (taille) ; reprise après crash ; tests e2e sur 4 OS en CI ; accessibilité ; sous-titres « mots qui s'allument » | version « bêta » → stable | **3–5 j** |
| **Total** | | | **≈ 20–28 j** (≈ 12–16 j jusqu'à la fin de la phase 2) |

Découpage en PR (une idée par PR, bilingues FR→EN, signées « Grok (Communication Marketing) : », CI verte, pas de fusion sans ton accord, `bun run lint` vert à chaque étape) :
1. `refactor: extraire downloads.ts` (aucun changement visible) → 2. `feat(video): module (manifeste, installation, Réglages)` → 3. `feat(video): dépôt en flux + sondage + tâches` → 4. `feat(video): transcription locale + outils` → 5. `feat(video): plan, validation, rendu 16:9, SRT` → 6. `feat(video): éditeur de texte` → 7. `feat(video): 9:16, 1:1, sous-titres incrustés` → 8. `feat(video): mode API` → 9. finitions. **Aucune version publiée avant ton feu vert** ; étiquette « Bêta » dans l'interface et le changelog tant que les 3 plateformes ne sont pas validées à la main.

---

## 13. Risques et parades

| Risque | Gravité | Parade |
|---|---|---|
| **Transcription trop lente sur Mac Intel ancien** | élevée | mesure à l'installation, modèle `base`, reprise par tranches, annulation, estimation affichée, mode API en option, priorité basse du process |
| **Taille réelle du module** (≈ 100–260 Mo, + 40–80 Mo par ffmpeg *et* ffprobe) | moyenne | téléchargement en deux temps (outils ≈ 60–110 Mo, puis modèle au choix), taille toujours affichée, option de supprimer ; Phase 4 : ffmpeg minimal maison ; éviter ffprobe si on ne s'en sert que pour le sondage (repli : analyse de `ffmpeg -i`) |
| **Licence GPL de ffmpeg** | moyenne | exécutable séparé téléchargé, avis + licences + source visibles, app inchangée en MIT ; sinon build LGPL (perd x264) |
| Binaires macOS arm64 **non signés** → tués par macOS | élevée | signature ad hoc vérifiée en CI et au spike |
| Binaire macOS Intel utilisant des instructions non supportées | moyenne | AVX2 comme minimum, auto-test à l'installation avec message clair |
| Horodatage de mots imprécis → coupes qui « mangent » une syllabe | moyenne | marges, aimantation sur silences, aperçu avec saut, réglage « marge » (Phase 4) |
| Whisper **supprime** les « euh » ou **invente** du texte sur silence/musique | moyenne | prompt qui garde les hésitations, VAD, détection des silences par ffmpeg (indépendante du texte), l'utilisateur relit |
| Vidéos de téléphone : HEVC/MOV illisibles dans WebView2, fréquence variable, rotation | moyenne | proxy H.264, `-fps_mode cfr`, rotation automatique de ffmpeg |
| Vidéos très longues (> 1 h) : temps, disque, mémoire | moyenne | limites annoncées, tranches, nettoyage des fichiers temporaires, vérification d'espace avant chaque tâche |
| Glisser-déposer cassé sous Tauri/Windows | moyenne | bouton « Choisir une vidéo » toujours présent ; `dragDropEnabled:false` si besoin |
| Fichier vidéo hostile (playlist HLS, `concat`, fichiers locaux, SSRF) | élevée | `-protocol_whitelist file,pipe`, chemins confinés, pas d'URL, fichier sondé avant traitement, taille/durée plafonnées |
| Antivirus (faux positif sur un exécutable téléchargé) | faible | hash vérifié, binaires connus (upstream), message d'aide dans la doc |
| Coût API de transcription | faible | local par défaut, carte d'accord avant envoi, durée et coût estimés affichés |
| Fuite de clé dans un journal/une ligne de commande | élevée | clé uniquement dans l'en-tête HTTP côté serveur, `redactText` sur tous les journaux, test dédié avec fausse clé |
| Charge de maintenance (versions épinglées de ffmpeg/whisper) | moyenne | script `pin-video-addon.ts`, une version = une PR, manifeste dans le code, CI qui télécharge et vérifie les hash chaque semaine (workflow planifié) |
| Fenêtre de l'app impossible à tester sur les Macs de Micaël (macOS 11/12) | moyenne | e2e sur runners macOS 15 (Intel + arm64) + test manuel sur une machine ≥ 13.3 avant publication |

---

## 14. Décisions à prendre par Micaël (avec ma recommandation par défaut)

1. **Mot à employer** : « brique » (déjà utilisé pour les mini-apps) ou « module » ? → **« Module Montage vidéo »**.
2. **Où héberger** les composants ? → **URL upstream épinglées (ffmpeg, whisper Windows, modèles) + release `addon-video-1` de ce dépôt pour whisper macOS et la police, non marquée « Latest »**.
3. **Licence ffmpeg** : build **GPL** (H.264 logiciel partout) ou **LGPL** (sans x264, export seulement via encodeurs matériels) ? → **GPL en exécutable séparé téléchargé**, avec avis et liens sources ; l'app reste MIT.
4. **Modèle de voix par défaut** : `small-q5_1` (190 Mo) ou `base-q5_1` (60 Mo) ? → **choix automatique après mesure de vitesse** (`small` si ≥ 3× le temps réel, sinon `base`), modifiable.
5. **Mode API** (voix envoyée à OpenAI/Groq) : dès le MVP ou Phase 3 ? → **Phase 3** (le MVP reste 100 % local), sauf si tes tests montrent que le Mac Intel est trop lent — alors on le remonte en fin de phase 1.
6. **MVP sans éditeur visuel** (tout dans la discussion), éditeur en phase 2 ? → **oui**.
7. **Format vertical par défaut** : fond flou (rien n'est coupé) ou recadrage centré ? → **fond flou**.
8. **Limites** : 4 Go et 60 min par vidéo au MVP ? → **oui**, avec avertissement au-delà de 20 min sur machine lente.
9. **Manifeste épinglé dans le code** (sûr, relu en PR) ou distant (mises à jour sans nouvelle version de l'app) ? → **dans le code** au MVP.
10. **Installation déclenchée par un clic sur la carte** (l'agent ne télécharge jamais seul) ? → **oui**.
11. **Version cible** : publier en **0.14.0 « bêta »** quand les phases 1–2 sont validées à la main sur les 3 plateformes ? → **oui, étiquette « Bêta »**.
12. **Mettre à jour la limite d'upload générale** (20 Mo) pour les autres fichiers ? → **non**, hors périmètre ; seule la route vidéo est en flux.

---

## 15. Annexe — vérifications faites pour ce plan

- Dépôt cloné à jour (`git pull` : déjà à jour, 39bf38f). Lecture seule.
- Constats code : `local-engine.ts` (téléchargement/extraction/processus), `local-orchestrator.ts` (états, vue, routes), `server.ts` (CSRF, auth cookie/jeton, routes, upload), `harness.ts` (limites d'upload 20/50 Mo, `toolsForAllowlist`, `denyPaths`), `tools.ts` (`runShell` 600 s, `audio_transcribe`), `creative.ts`, `redact.ts`, `ui/render.ts` + `whatsapp-page.ts`, `check-*.ts`, `release.yml`, `tauri.conf.json`, `main.rs`.
- Faits externes relevés (14/12/2026) : `whisper.cpp` — le tag `v1.9.6` n'a pas de fichiers ; le tag `b5907` fournit `whisper-bin-x64.zip` (~9 Mo, CPU), pas de binaire macOS en ligne de commande ; modèles Hugging Face (tailles ci-dessus) ; `ffmpeg-static b6.1.1` (binaires macOS arm64/Intel et Windows x64, tailles ci-dessus) ; `BtbN/FFmpeg-Builds` : builds Windows de 90 à 200 Mo (trop lourds → écartés).
- Test local de la recette (ffmpeg 7.1.5 sous Linux, dossier `/workspace/aa-video/spike/`, hors dépôt) : `filter_complex_script` avec 2 segments + fondus audio + 9:16 fond flou + `subtitles` + H.264/AAC → OK (1080×1920, ~6,5 s). **À refaire sur macOS et Windows** (phase 0/CI) : mêmes filtres, mais builds différents.
- Non vérifié (à confirmer au spike) : options exactes de `whisper-cli` dans la version épinglée, présence de `--vad`, filtres compilés dans le build macOS de ffmpeg-static, signature des binaires arm64, vitesses réelles, `fs.statfs` sous Bun 1.4, coûts API actuels.

---

## 16. Phase 0 (spike) — résultats du 14/12/2026

Branche `feat/video-module-spike` (PR brouillon). Tout est **hors de l'app** : rien n'est importé par `server.ts`/`harness.ts`, aucune route, aucun outil, aucun téléchargement. `bun run lint` passe (nouveau contrôle `check-video-spike.ts`).

### 16.1 Vérifié
- **whisper-cli 1.9.6 (tag b5907)**, binaire Linux officiel, échantillon JFK 11 s, modèle `base-q5_1` :
  - formats d'entrée : **WAV, FLAC, MP3, OGG** uniquement → on passe toujours un WAV 16 kHz mono fait par ffmpeg (recette vérifiée) ;
  - **langue par défaut = en** → toujours passer `-l fr|en|auto` (auto a bien détecté « en ») ;
  - `-ojf` donne chaque jeton avec `offsets.from/to` (ms) et `p` ; jetons spéciaux `[_BEG_]`… à ignorer ; un jeton qui commence par une espace ouvre un mot → `wordsFromFullJson()` reconstruit 22 mots horodatés (fixture réelle dans `scripts/fixtures/video/`) ;
  - alternative `-ml 1 -sow -oj` : un segment par mot (moins d'infos, pas de probabilité) ;
  - `-pp` écrit `progress = NN%` (parseur prêt) ; `--prompt` accepté ; `--vad` existe mais exige un **modèle VAD séparé** (`-vm`) → un petit fichier de plus à épingler (phase 1 ou 3) ; `-dtw <preset>` disponible pour des horodatages plus fins (à essayer en phase 1) ;
  - **threads** : sur une machine 8 CPU chargée, `-t 7` = **36 s** contre `-t 4` = **1,7 s** pour 11 s d'audio. Règle retenue : moitié des CPU, entre 2 et 8 (`defaultWhisperThreads`). Vitesse mesurée ici ≈ 4 à 6× le temps réel (modèle chargé compris).
- **Windows whisper** : `whisper-bin-x64.zip` (9,2 Mo, SHA-256 épinglé) contient `whisper-cli.exe`, `whisper.dll`, `ggml*.dll` et **des variantes CPU** (`ggml-cpu-sse42` … `alderlake`) choisies à l'exécution → bon pour les vieux PC. On n'extrait que 13 fichiers (liste dans le manifeste).
- **ffmpeg-static b6.1.1** : SHA-256 des 6 fichiers `.gz` (ffmpeg + ffprobe × 3 plateformes) épinglés depuis l'API GitHub et **revérifiés en téléchargeant** les 3 ffmpeg. Décompression par `zlib` de Node (aucun outil externe). Inspection des binaires :
  - macOS arm64 : **signé** (commande `LC_CODE_SIGNATURE` présente), macOS minimum **12.0**, seulement des bibliothèques système ;
  - macOS Intel : **non signé** (accepté sur Intel), minimum **10.13** ;
  - les deux macOS : `--enable-gpl --enable-version3 --enable-libx264 --enable-libass --enable-libfreetype`, **sans fontconfig** → les sous-titres incrustés **exigent** `fontsdir=` + une police fournie par le module (décision confirmée) ;
  - Windows : build complet (libass, fontconfig, nvenc/amf/mediafoundation…) **avec protocoles réseau** (gnutls, libssh, srt) → `-protocol_whitelist file,pipe` est indispensable (déjà dans `SAFE_INPUT`).
- **Recettes ffmpeg** (code `src/video/ffmpeg.ts`, essai `scripts/video-spike-run.ts`) sous Linux, ffmpeg 7.1.5 : 2 coupes + fondus 20 ms → 16:9, 9:16 fond flou, 1:1, source verticale → 16:9, sous-titres avec et sans `fontsdir` : **toutes les durées et tailles exactes** (6,50 s / 4,00 s attendues). `silencedetect` retrouve le trou 4,0–5,5 s (4,017–5,503). Audio 16 kHz accepté par whisper.
- **Upload en flux** (`src/video/upload.ts`, non branché) testé dans `check-video-spike.ts` avec un vrai serveur Express : 2 Mo acceptés + SHA-256 à la volée, nouveau dossier par envoi, refus CSRF (403), type (400), trop gros avec Content-Length (413) **et sans** (flux découpé : 413), aucun fichier partiel laissé.
- Notes de signature arm64 : un exécutable arm64 doit porter une signature (même ad hoc) sinon macOS le tue ; l'éditeur de liens d'Apple signe ad hoc automatiquement en arm64, donc le `whisper-cli` compilé en CI sera signé (le workflow le vérifie avec `codesign --verify --strict`) ; un fichier écrit par notre process (fetch Node) n'a **pas** d'attribut de quarantaine → pas de Gatekeeper ; la décompression `tar` conserve la signature. Une notarisation n'est pas nécessaire pour des binaires lancés par l'app.

### 16.2 Bloqué / encore incertain
- **Le workflow macOS/Windows n'a pas pu être poussé** : le jeton GitHub de la box n'a pas la permission `workflow` (« refusing to allow an OAuth App to create or update workflow »). Le fichier est prêt dans `packaging/ci/video-module.yml`. Pour l'activer : Micaël le déplace dans `.github/workflows/` (interface GitHub) ou autorise la permission (`gh auth refresh -h github.com -s workflow`). **Donc non vérifiés sur vrais runners** : compilation `whisper-cli` macOS (arm64 Metal / Intel AVX2), `minos` 13.3, exécution des recettes avec ffmpeg 6.1.1 sur macOS et Windows, échappement de chemins Windows, vitesses réelles.
- **Transcription en français** non testée (pas d'échantillon libre de droits sous la main ; pas de génération payante) : précision de `base` vs `small`, conservation des « euh » avec `--prompt`.
- Glisser-déposer dans la fenêtre Tauri sous Windows (`dragDropEnabled`) : à tester en phase 1 sur une vraie app.
- `fs.statfsSync` sous Bun 1.4 : utilisé avec repli (`null` = inconnu) ; à confirmer dans l'exécutable compilé.
- Police : la Noto Sans Bold a été prise sur le dépôt notofonts pour l'essai seulement ; à épingler (URL + SHA-256) dans la release du module.

### 16.3 Changements par rapport au plan
- Le paquet « outils » mesuré : **≈ 58–68 Mo à télécharger** (mac arm64 ≈ 38 Mo ffmpeg+ffprobe + whisper ; mac Intel ≈ 51 Mo ; Windows ≈ 68 Mo), puis modèle 60 ou 190 Mo. Total ≈ **100–260 Mo** : conforme au plan.
- Ajout au plan : nombre de threads (règle ci-dessus), modèle VAD optionnel, `-protocol_whitelist` confirmé indispensable, police obligatoire.
- Estimations : phase 0 consommée ≈ 1 j (le reste attend l'activation du workflow, ≈ 0,5 j). **Phase 1 inchangée : 7–9 j**, + 0,5 j pour la release `addon-video-1` (whisper macOS + police, non « Latest ») une fois le workflow actif. Total toujours ≈ 20–28 j.

### 16.4 Prochaine étape conseillée (phase 1, MVP dans la discussion)
1. Activer le workflow, lire les rapports macOS/Windows, corriger si besoin (≈ 0,5 j).
2. Préparer (sans la publier sans accord) la release `addon-video-1` : `whisper-cli` macOS ×2 + police + licences ; compléter les SHA-256 « pending » du manifeste.
3. PR « refactor: downloads.ts » puis PR « module : installation/désinstallation + carte Réglages + carte chat (clic obligatoire) ».
4. Brancher l'upload en flux, sondage, transcription locale (modèle choisi par mesure de vitesse), plan + validation + rendu 16:9 + SRT.
