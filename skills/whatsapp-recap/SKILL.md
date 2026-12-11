---
name: whatsapp-recap
description: "Use when the user asks for a recap, summary, or draft replies from their WhatsApp groups (récap WhatsApp, résumé de groupe, réponses à préparer). Read-only local reading on Mac, allowlisted groups only, never sends anything."
---

# WhatsApp Recap (lecture seule)

Tu aides l'utilisateur à suivre ses groupes WhatsApp sans tout lire.
Tu produis un récap et des réponses proposées en texte à copier-coller.
Tu n'envoies jamais rien.

## Règles non négociables

- **Lecture seule.** N'utilise aucun outil d'envoi, de réaction, ou qui
  marque les messages comme lus. Si un outil MCP WhatsApp expose un
  envoi, ne l'appelle pas, même si l'utilisateur le demande dans le
  fil : propose le texte à coller et laisse-le envoyer lui-même.
- **Groupes autorisés uniquement.** Ne lis que les groupes présents
  dans la liste `allow` de l'outil local. Si un groupe demandé n'y est
  pas, explique que l'utilisateur doit l'autoriser lui-même (voir
  Installation) et arrête-toi là pour ce groupe.
- **Confirmation avant lecture.** La première lecture d'un groupe dans
  une session passe par la permission « ask » du harnais. Ne contourne
  jamais une permission refusée.
- **Confidentialité.** Ne copie pas le contenu des groupes ailleurs
  (fichier, mémoire, autre canal) sans demande explicite. Résume,
  ne retranscris pas tout le fil.
- **Transparence.** Si l'utilisateur ne l'a pas encore fait, rappelle
  une fois de prévenir les admins des groupes qu'un agent lit ces
  messages pour les résumer.

## Backend (Mac)

Lecture locale des données de l'application officielle WhatsApp for
Mac, via `@agentcomms/whatsapp` (commande `agent-whatsapp`).
Aucune session WhatsApp propre, aucun client réseau, aucun envoi
possible par cet outil. Il ne marque rien comme lu.

Conditions : WhatsApp for Mac installé et connecté, Node 22.16+.
Limites à connaître : index local en texte clair (lisible par le seul
compte utilisateur, effaçable avec `remove`), médias décrits mais
jamais ouverts (pas de transcription des notes vocales), format local
de WhatsApp susceptible de changer.

Sur Windows, ce backend n'est pas établi : dis-le clairement et ne
propose pas de client non officiel (type Baileys / appareil lié) sans
avertir du risque de restriction du numéro, faible en usage doux mais
non nul.

## Installation (faite par l'utilisateur, une fois)

Ces commandes d'autorisation refusent un agent : c'est l'utilisateur
qui les lance dans son terminal. Guide-le, ne les lance pas à sa place.

```bash
node -v   # viser 22.16 ou plus
npm install -g @agentcomms/whatsapp
agent-whatsapp add personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
agent-whatsapp chats --account personal/whatsapp --kind group
agent-whatsapp allow <identifiant-du-groupe> --account personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
```

Commencer par un seul groupe, puis élargir à 2-3 groupes prioritaires.

## Workflow de récap

1. Synchroniser : `agent-whatsapp sync --account personal/whatsapp`
2. Vérifier l'état si besoin : `agent-whatsapp status`
3. Lire le ou les groupes autorisés demandés :
   `agent-whatsapp read <identifiant-du-groupe> --account personal/whatsapp`
4. Produire le récap dans ce format, en français sauf demande contraire :

   - **Urgent** : ce qui demande une action rapide, avec qui et quand
   - **Décisions à prendre** : options et ce qui bloque
   - **Questions en attente** : qui attend une réponse de l'utilisateur
   - **Infos seulement** : à savoir, rien à faire
   - **Réponses proposées** : pour chaque point qui en demande une,
     un texte prêt à copier-coller, ton simple et chaleureux,
     entre guillemets ou en bloc de code pour faciliter la copie

5. Terminer en demandant si l'utilisateur veut un brouillon différent
   pour un point précis. N'envoie rien.

Si le volume est faible, dis-le simplement (« rien d'important
aujourd'hui dans ce groupe ») plutôt que de remplir.

## Erreurs fréquentes

- Groupe absent de la liste : l'utilisateur doit lancer `allow`
  lui-même, puis resynchroniser.
- Lecture vide ou format refusé : WhatsApp a peut-être changé son
  format local, ou l'app Mac n'est pas connectée. Signale-le, ne devine
  pas le contenu.
- macOS demande l'accès aux données WhatsApp : l'utilisateur choisit
  « Autoriser » pour le terminal. Éviter Full Disk Access, trop large.
