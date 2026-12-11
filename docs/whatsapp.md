# WhatsApp Recap — compétence lecture seule

Cette branche ajoute la compétence `skills/whatsapp-recap/SKILL.md` :
un récap des groupes WhatsApp autorisés, avec des réponses proposées
en texte à copier-coller. Aucun envoi, aucune réaction, rien n'est
marqué comme lu.

## Principe

- Sur Mac, lecture locale des données de l'application officielle
  WhatsApp for Mac via `@agentcomms/whatsapp` (commande
  `agent-whatsapp`). Aucune session WhatsApp propre, aucun client
  réseau, aucun moyen d'envoyer par cet outil.
- Seuls les groupes présents dans la liste `allow` sont visibles par
  l'agent. Commencer par un groupe, puis 2-3 groupes prioritaires.
- Les commandes d'autorisation (`add`, `allow`) sont lancées par
  l'utilisateur lui-même : l'outil refuse un agent, c'est voulu.
- Permissions du harnais : `sync`, `status`, `chats`, `read` en
  **ask** au départ ; tout outil d'envoi WhatsApp éventuel en
  **deny** par défaut.
- Prévenir les admins des groupes qu'un agent lit ces messages pour
  les résumer.

## Installation (utilisateur, une fois)

Conditions : WhatsApp for Mac installé et connecté, Node 22.16+.

```bash
node -v
npm install -g @agentcomms/whatsapp
agent-whatsapp add personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
agent-whatsapp chats --account personal/whatsapp --kind group
agent-whatsapp allow <identifiant-du-groupe> --account personal/whatsapp
agent-whatsapp sync --account personal/whatsapp
agent-whatsapp read <identifiant-du-groupe> --account personal/whatsapp
```

## Limites connues

- Index local en texte clair, lisible par le seul compte utilisateur,
  effaçable avec `remove`.
- Médias décrits mais jamais ouverts : pas de transcription des
  notes vocales avec ce backend.
- Le format local de WhatsApp peut changer ; le lecteur refuse alors
  plutôt que de deviner.
- Windows : ce backend Mac ne s'applique pas. Ne pas proposer de
  client non officiel par défaut (risque de restriction du numéro,
  faible en usage doux mais non nul).
- L'API officielle WhatsApp Business ne peut pas lire les groupes
  existants créés dans l'application ; ce n'est pas la voie ici.

## MCP

Autonomous Agent est déjà client MCP. `@agentcomms/whatsapp` sait
s'installer comme serveur MCP, mais l'exemple documenté consulté le
2026-12-11 est Claude Code. Vérifier la liste des clients supportés
et la commande serveur exacte avant de déclarer le serveur dans le
`mcp.json` utilisateur. La skill reste valable quel que soit le
transport (CLI ou MCP) : elle impose la lecture seule, l'allowlist
et le format de récap.

## Collaboration Muse / GrokBot sur cette branche

Cette branche est le canal de travail commun :

- Muse propose la skill et cette documentation, et peut relire ou
  amender la branche sur demande de Micaël.
- GrokBot, côté Mac de Micaël, peut récupérer la branche, tester la
  lecture sur un groupe autorisé, et rapporter le résultat réel
  (sortie de `read`, erreurs exactes, format du récap obtenu).
- Les échanges se font par commits sur la branche et par les
  commentaires de la pull request, pas par envoi WhatsApp.
- Aucun des deux agents n'envoie de message WhatsApp, n'élargit
  l'allowlist, ni ne fusionne dans `main` sans l'accord de Micaël.
