# Autonomous Agent v0.13.0

**[Français](#francais) | [English](#english)**

<a id="francais"></a>

## Français

### Nouveauté : récap WhatsApp, en lecture seule (Mac)

- **Un récap de tes groupes WhatsApp, sans jamais rien envoyer.** Sur Mac, avec l'application officielle
  **WhatsApp pour Mac** installée et connectée (elle demande macOS 12.1 ou plus récent), l'agent lit les
  conversations déjà présentes sur ton Mac et te prépare un récap : points urgents, décisions à prendre,
  questions en attente, infos seulement.
- **Autorisation discussion par discussion.** Dans **Réglages → WhatsApp**, tu coches toi-même chaque groupe
  ou discussion que l'agent a le droit de lire. Sans autorisation, il ne lit rien — et il ne peut ni élargir
  cette liste, ni envoyer de message.
- **Réponses proposées, jamais envoyées automatiquement.** Pour chaque discussion autorisée, l'agent propose
  des réponses modifiables : tu les copies-colles, ou tu cliques toi-même pour ouvrir un brouillon dans
  WhatsApp et appuyer sur Envoyer quand tu es prêt.

### Limites, en toute honnêteté

- **Lecture seule** : aucun envoi depuis l'application, par construction.
- **Mac uniquement** pour cette nouveauté : sous Windows, ignore l'écran Réglages → WhatsApp, il n'y a pas de
  lecture locale.
- **Pas de transcription des messages vocaux** : les médias sont signalés, pas ouverts.
- **Index local en texte clair** : la copie locale des discussions autorisées est lisible par ton compte
  utilisateur sur ton Mac ; elle n'est pas chiffrée. Ne partage pas ce dossier.
- WhatsApp pour Mac doit rester installé et connecté pour que les récaps soient à jour.
- **Test dans l'application sur Mac pas encore fait** : le récap a été testé en ligne de commande sur un vrai Mac
  (macOS 12.7.6) et l'écran Réglages → WhatsApp dans un navigateur servi par le serveur seul. Le parcours complet
  dans l'application de bureau n'a pas encore été testé sur Mac.
- **L'application de bureau demande macOS 13.3 ou plus récent** (puce Apple ou Intel). Sur un Mac plus ancien, par
  exemple macOS 12.7, l'application peut refuser de s'ouvrir, même si WhatsApp pour Mac y fonctionne.

### Téléchargements

- **Mac avec puce Apple (M1, M2, M3, M4…)** : `AutonomousAgent-macos-arm64.zip`
- **Mac avec processeur Intel** : `AutonomousAgent-macos-intel.zip`
- **Windows 10 / 11 (64 bits)** : `AutonomousAgent-windows-x64.exe`
- Empreintes de contrôle : `SHA256SUMS.txt`

L'application n'est pas encore signée : sur Mac, clic droit sur l'app → **Ouvrir** → **Ouvrir** ; sur Windows,
**Informations complémentaires** → **Exécuter quand même**.

---

<a id="english"></a>

## English

### New: WhatsApp recap, read-only (Mac)

- **A recap of your WhatsApp groups, without ever sending anything.** On Mac, with the official
  **WhatsApp for Mac** app installed and connected (it requires macOS 12.1 or newer), the agent reads the
  conversations already on your Mac and prepares a recap: urgent points, decisions to make, pending
  questions, info only.
- **Chat-by-chat permission.** In **Settings → WhatsApp**, you tick each group or chat the agent may read.
  With no permission it reads nothing — and it can neither widen that list nor send any message.
- **Suggested replies, never sent automatically.** For each allowed chat, the agent suggests editable
  replies: copy-paste them, or click yourself to open a draft in WhatsApp and press Send when ready.

### Limits, honestly

- **Read-only**: no sending from the app, by construction.
- **Mac only** for this feature: on Windows, ignore the Settings → WhatsApp screen; there is no local read.
- **No voice-note transcription**: media are mentioned, never opened.
- **Plaintext local index**: the local copy of allowed chats is readable by your user account on your Mac;
  it is not encrypted. Do not share that folder.
- WhatsApp for Mac must stay installed and connected for recaps to stay up to date.
- **In-app test on Mac not done yet**: the recap was tested on the command line on a real Mac (macOS 12.7.6), and
  the Settings → WhatsApp screen in a browser served by the server alone. The full flow inside the desktop app has
  not been tested on a Mac yet.
- **The desktop app requires macOS 13.3 or newer** (Apple Silicon or Intel). On an older Mac, e.g. macOS 12.7, the
  app may refuse to open, even though WhatsApp for Mac works there.

### Downloads

- **Mac with Apple Silicon (M1, M2, M3, M4…)** : `AutonomousAgent-macos-arm64.zip`
- **Mac with an Intel processor** : `AutonomousAgent-macos-intel.zip`
- **Windows 10 / 11 (64-bit)** : `AutonomousAgent-windows-x64.exe`
- Checksums: `SHA256SUMS.txt`

The app is not signed yet: on Mac, right-click the app → **Open** → **Open**; on Windows,
**More info** → **Run anyway**.
