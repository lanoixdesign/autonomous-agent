# autonomous-agent

La présentation est bilingue dans un seul fichier : **[README — Français](../README.md#francais)**.
La documentation détaillée est dans [docs/](README.md).

## Exigences requises pour la mini-IA locale (Ministral 3 3B)

La [mini-IA locale](orchestrator.md#francais) est facultative et **désactivée par défaut**. Ces exigences ne
concernent que la mini-IA. Sans elle, l'appli fonctionne sur les ordinateurs pour lesquels elle est proposée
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

