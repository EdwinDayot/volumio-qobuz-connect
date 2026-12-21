# Qobuz Connect Community pour Volumio 4

Récepteur communautaire qui apparaît dans **Qobuz Connect**, dans les applications
Qobuz officielles. Nécessite un abonnement Qobuz actif et un appareil de commande
sur le même réseau lors de la connexion initiale. Aucun abonnement Volumio Premium.

Le téléphone ou l’ordinateur transmet au récepteur une autorisation dédiée. Le
récepteur télécharge et lit ensuite la musique lui-même ; le son ne transite pas
par AirPlay. Aucun mot de passe Qobuz ni identifiant API privé n’est demandé.
Les jetons délégués restent en mémoire. Après un redémarrage, sélectionner à nouveau
l’appareil depuis Qobuz.

## Architecture

- `index.js` : cycle de vie Volumio, réglage du nom et attribution exclusive de la
  sortie audio. Le récepteur ne prend la sortie que lorsqu’une lecture est demandée.
  Le retour vers une autre source attend la fermeture effective du périphérique.
- La version CPAL 0.17.3 inclut un correctif local de sa conversion de limite
  ALSA en 32 bits : une limite non signée débordante était interprétée comme un
  maximum d’une seule trame. Le tampon audio de 4096 trames est alors accepté
  sans supprimer la validation des tailles supportées.
- `native/` : adaptateur du lecteur et du récepteur Qobine, version source figée
  `4ef5284d75226358e7b7dc02c46efb43e9d465fb`, et de `qobuz-connect` 0.1.3.
  Le mode utilisé reçoit les autorisations de l’application Qobuz. Il ne recherche
  pas de secret d’application dans le lecteur web. L’identifiant public annoncé
  reprend celui de l’exemple LAN de `qobuz-connect`.
- Le périphérique ALSA `default` de Volumio est utilisé, sans modifier la
  configuration ALSA, le volume matériel ou les autres services.

## Construire pour Volumio ARM 32 bits / Debian Bookworm

Python 3, Git, Node 20+ et Docker sont nécessaires sur la machine de construction.

```sh
npm ci
npm test
python3 scripts/prepare-native.py
docker build -t volumio-qobuz-build -f scripts/Dockerfile.build scripts
docker run --rm -v "$PWD:/source" -v volumio-qobuz-cargo:/usr/local/cargo/registry \
  volumio-qobuz-build cargo build --release --target armv7-unknown-linux-gnueabihf \
  -p volumio-qobuz-receiver
cp .build/qobine/target/armv7-unknown-linux-gnueabihf/release/volumio-qobuz-receiver bin/
chmod +x bin/volumio-qobuz-receiver install.sh uninstall.sh
```

Le répertoire `.build/qobine` contient le code source exact du binaire, y compris
les adaptations locales. Il est distinct des dépendances Cargo d’autres projets.
Conserver ce répertoire et son `Cargo.lock` pour reproduire un binaire distribué.

## Utilisation

Installer le plugin avec le gestionnaire de plugins local de Volumio puis l’activer.
Redémarrer le service Volumio après la première installation pour charger le plugin.
Dans Qobuz, ouvrir la liste Qobuz Connect et sélectionner **Volumio**. Le nom peut
être changé dans les paramètres du plugin. Le port TCP 39621 et la découverte mDNS
UDP 5353 doivent être accessibles sur le réseau local.

Pour revenir aux radios et aux autres sources, lancer une lecture depuis Volumio.
La file Volumio existante est conservée. Désactiver le plugin arrête le récepteur
et retire son annonce réseau.

## Limites

Intégration non officielle, non affiliée à Qobuz ou Volumio. Les modifications du
service Qobuz peuvent casser la compatibilité. Les fonctions de répétition, de
lecture aléatoire et de lecture automatique dépendent des limites de la version
Qobine utilisée ; consulter son `connect-module/README.md`.
La découverte réseau et la lecture de bout en bout doivent être vérifiées
séparément : une annonce mDNS ne prouve pas que la musique est lue.
Les vérifications effectuées sur le Raspberry Pi sont consignées dans [VERIFICATION.md](VERIFICATION.md).

## Licences

Ce plugin et ses adaptations sont sous GPL-3.0-or-later, comme Qobine.
Qobine : https://github.com/SofusA/qobine.
`qobuz-connect` : MIT, https://github.com/ciaens/qobuz-connect.
Les dépendances conservent leurs licences respectives. Pour redistribuer le binaire,
fournir son code source complet correspondant et les notices de ses dépendances.
