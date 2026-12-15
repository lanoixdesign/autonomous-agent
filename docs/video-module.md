# Video module / Module Montage vidéo

**[Français](#francais) | [English](#english)** · [← Docs](README.md)

> Phase 0 only. Nothing in the app uses this code yet: no download, no new route, no new tool. The module stays
> **off** until Phase 1, and will only download after a **click from the user**.

<a id="francais"></a>

## Français

Le montage vidéo sera un **module optionnel** : l'app de base ne grossit pas. Quand quelqu'un veut monter une vidéo,
l'app propose de télécharger le module (ffmpeg, ffprobe, whisper.cpp et un modèle de voix) dans
`AutonomousAgent/data/addons/video/`. Chaque fichier est vérifié (SHA-256) avant usage.

Ce qui existe dans cette phase 0 :

| Fichier | Rôle |
|---|---|
| `src/video/manifest.ts` | versions et empreintes SHA-256 épinglées (ffmpeg 6.1.1 static, whisper.cpp b5907, modèles Whisper) |
| `src/video/ffmpeg.ts` | recettes ffmpeg (audio 16 kHz, silences, coupes + fondus, 16:9 / 9:16 fond flou / 1:1, sous-titres) |
| `src/video/whisper.ts` | arguments de `whisper-cli`, lecture du JSON complet en mots horodatés, nombre de threads |
| `src/video/upload.ts` | prototype d'envoi **en flux** (4 Go max), **non branché** sur le serveur |
| `scripts/check-video-spike.ts` | contrôles lancés par `bun run lint` |
| `scripts/video-spike-run.ts` | essai réel (télécharge, rend, transcrit) sur une machine ou un runner |
| `.github/workflows/video-module.yml` | workflow GitHub (compile `whisper-cli` pour macOS, essaie les recettes sur macOS et Windows ; artefacts seulement, ni release ni tag) |

Licences : ffmpeg (build ffmpeg-static) est sous **GPL-3.0** ; il est téléchargé par l'utilisateur et lancé comme un
programme séparé, l'app reste sous **MIT**. whisper.cpp et les modèles Whisper sont sous **MIT**.

<a id="english"></a>

## English

Video editing will be an **optional module**: the base app does not grow. When someone wants to edit a video, the app
offers to download the module (ffmpeg, ffprobe, whisper.cpp and a voice model) into `AutonomousAgent/data/addons/video/`.
Every file is checked (SHA-256) before use.

Phase 0 contents: see the table above (manifest, ffmpeg recipes, whisper helpers, a streaming-upload prototype that is
**not mounted**, a lint check, a spike runner and a GitHub workflow (`.github/workflows/video-module.yml`)).

Licenses: ffmpeg (ffmpeg-static build) is **GPL-3.0**; the user downloads it and the app runs it as a separate program,
so the app stays **MIT**. whisper.cpp and the Whisper models are **MIT**.

### Spike findings (14/12/2026)

- `whisper-cli` 1.9.6: input WAV/FLAC/MP3/OGG; default language is **en** (always pass `-l`); `-ojf` gives per-token
  offsets and probabilities (words are rebuilt from tokens starting with a space); `-pp` prints progress;
  `--vad` needs a separate VAD model file (`-vm`). Threads: half the CPUs (oversubscription made 11 s of audio take
  36 s instead of 1.7 s on a busy 8-CPU machine).
- ffmpeg-static b6.1.1: macOS builds have libass + freetype but **no fontconfig** → burned subtitles need
  `fontsdir=` with a font shipped in the module. The macOS arm64 binary carries a code signature (min macOS 12.0);
  the Intel one is unsigned (fine on Intel, min macOS 10.13). The Windows build includes network protocols (gnutls,
  libssh, srt): we always pass `-protocol_whitelist file,pipe`.
- The whole recipe chain (cuts + fades, 3 formats, subtitles with `fontsdir`, silencedetect, audio for Whisper) passes
  on Linux (ffmpeg 7.1.5). macOS/Windows runs wait for the workflow to be activated.


## Phase 1 (MVP) — dans la discussion / in the chat

**Français**
- Le module est **optionnel** et rien n'est téléchargé sans un clic : l'agent n'a que l'outil `video_addon`, qui affiche une carte « Installer » (taille, liste détaillée, progression, annulation). Désinstallation : `POST /app/video/uninstall`.
- Installation dans `<état>/addons/video` : ffmpeg/ffprobe, whisper-cli, modèle `base-q5_1`, polices Noto Sans + Anton (OFL), toutes vérifiées par SHA-256. Les entrées whisper macOS sont désormais épinglées sur la release `addon-video-1` (publiée le 15/12/2026 avec l'accord de Micaël, non marquée « Latest »), avec les SHA-256 des fichiers tels que publiés.
- Glisser une vidéo dans la discussion → envoi en flux (`POST /video/upload`, CSRF, 4 Go max) → projet dans `Montage/<id>/` → l'agent écoute (whisper local, toujours `-l`), propose un plan (pauses retirées par défaut) → **seul le bouton « Valider et lancer le rendu »** (route CSRF que l'agent ne peut pas appeler) autorise le rendu → MP4 16:9 + `.srt`, sous-titres incrustés en ASS.
- 4 styles : Classique (défaut), TikTok surligné (mot par mot), Bandeau, Minimal ; réglables en parlant à l'agent (« plus gros », « en jaune », « plus haut »), avec aperçu image ; le style est retenu par agent (`<état>/video-styles.json`).
- Outils une fois installé : video_projects, video_transcribe, video_transcript, video_plan, video_subtitle_style, video_render (écriture, refusé avant validation), video_status. Aucun outil de publication.

**English**
- The module is **optional**; nothing downloads without a click. Before install the agent only has `video_addon`, which shows an install card (size, detailed list, progress, cancel).
- Drop a video in the chat → streamed upload (CSRF, 4 GB) → local whisper transcription → agent plan → user-only **Validate** button → 16:9 MP4 + .srt with burned-in ASS subtitles (4 presets, adjustable by chat, still preview, remembered per agent).

**Dev / tests**
- `AA_VIDEO_FFMPEG`, `AA_VIDEO_FFPROBE`, `AA_VIDEO_WHISPER`, `AA_VIDEO_MODEL`, `AA_VIDEO_FONTS` : chemins locaux → module « prêt » sans téléchargement. `AA_VIDEO_PLATFORM` (dev) simule une plateforme pour voir la carte d'installation.
- `bun scripts/check-video-module.ts` (dans `bun run lint`, faux programmes) ; `bun scripts/video-e2e.ts <vidéo> [--lang fr] [--out dir]` avec les vrais programmes (lancé aussi par le workflow `video-module.yml` sur macOS/Windows avec l'échantillon jfk).
