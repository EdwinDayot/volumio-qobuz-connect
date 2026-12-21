# Vérification de la version 0.2 — 21 décembre 2026

Matériel : Volumio 4.264, Debian Bookworm, ARM 32 bits, HiFiBerry DAC2 HD.
Interface active : Artwork One 3.2.15.

## Audio

- Débordement du calcul des horodatages reproduit et corrigé en élargissant les
  champs en 64 bits avant leur multiplication ; le test a été exécuté sur le Pi.
- Rupture du tampon provoquée avec une suspension de 500 ms d’un flux silencieux.
  Avant correction, les callbacks audio restaient bloqués. Après correction :
  44 callbacks, une rupture récupérée, aucune autre erreur.
- Lecture réelle observée au-delà de trois minutes avec le DAC en état RUNNING.
  L’utilisateur a confirmé que le son était toujours présent.
- Pause et reprise contrôlées dans Volumio. Le flux testé est stéréo à 48 kHz,
  transport ALSA S32_LE, période 4096 trames et tampon 8192 trames. Ces paramètres
  ne constituent pas une mesure de fidélité bit à bit.

## File native

- Les requêtes REST et WebSocket standard `getQueue` renvoient les 16 titres
  Qobuz dans la file d’attente habituelle, sans source supplémentaire dans Parcourir.
- La position sélectionnée correspond au titre joué ; les occurrences répétées
  restent distinctes et les identifiants 64 bits sont conservés sans arrondi.
- La projection ne remplace ni n’enregistre la file persistante Volumio.
- Les opérations de lecture seule, le retour à la file ordinaire et le changement
  explicite de source sont testés sur le code réel du cœur Volumio.
- Les contrôles natifs Classic et Artwork One ont été testés sur leurs bundles
  réels : édition bloquée, déplacement désactivé, retour aux contrôles ordinaires.
  Le bundle adapté d’Artwork One est effectivement servi par le Pi.
- L’installateur est idempotent, refuse une version incompatible avant toute
  modification, restaure les fichiers d’origine et préserve les changements
  étrangers. Les fichiers d’origine des interfaces restent conservés.

## Preuves automatiques

- 18 tests JavaScript du contrôleur et du modèle de file.
- Deux tests Rust du pont de métadonnées, exécutés sur le Pi.
- Un test Rust de régression des horodatages, exécuté sur le Pi.
- Test matériel de reprise ALSA et tests d’intégration du cœur et des interfaces.

Les outils de contrôle visuel du bureau/navigateur étaient indisponibles lors
de la vérification finale : le contrôle des interfaces a porté sur leur code
réel, leurs composants et les API. Recharger l’interface pour charger le nouveau
bundle. L’intégration demeure communautaire et non officielle.
