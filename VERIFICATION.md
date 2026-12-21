# Vérification sur le matériel — 21 décembre 2026

- Volumio 4.264, Debian Bookworm, ARM 32 bits ; DAC HiFiBerry DAC2 HD.
- Plugin installé et activé dans le gestionnaire Volumio, sans modifier ses plugins Premium.
- « Volumio — Qobuz Connect » observé dans le sélecteur de l’application Qobuz officielle pour macOS.
- Connexion avec les jetons transmis par Qobuz ; aucune session Onde réutilisée.
- Lecture de « Lost Boys », Phoebe Bridgers, observée pendant plus d’une minute avec une position croissante.
- Sortie ALSA en état RUNNING : stéréo, 48 000 Hz, transport S32_LE,
  période de 4096 trames, tampon de 8192 trames. Ces paramètres ne constituent pas
  une mesure de fidélité bit à bit.
- Pause depuis Volumio : position 16 715 ms, état pause. Reprise avec la commande
  standard `toggle` : même service `qobuz_connect`, état play, position 18 082 ms.
- Retour vers la file Volumio : sortie du mode volatile et fermeture du DAC par le récepteur.
- Onze tests du contrôleur passent (`npm test`).
- Les SHA-256 du contrôleur JavaScript et du récepteur natif installés
  correspondent aux fichiers finaux du projet et de l’archive.

Le récepteur reste une intégration communautaire non officielle. Les applications
Android et iOS n’ont pas été testées pendant cette intervention.
