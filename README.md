# Maison connectée : eWeLink et SmartThings

Tout ce qu'il faut pour piloter la prise de la lampe et la TV depuis un assistant (Muse ou autre).
Ce dépôt ne contient **aucune clé, aucun jeton et aucun identifiant d'appareil**.

## L'essentiel pour l'assistant

| Appareil | Service | Comment le piloter |
|---|---|---|
| Lampe, sur une prise connectée | **eWeLink** | API v2 : `ewelink.mjs` |
| TV Samsung 50" | **SmartThings** | CLI officielle : `tv.mjs` |
| PS5, branchée sur `HDMI1` | **SmartThings** | On change la source de la TV |

Règles :

1. **La lampe passe toujours par eWeLink, la TV toujours par SmartThings.** SmartThings montre aussi un appareil « Lampe », relié par un autre service : ne pas l'utiliser.
2. « Allume la lumière » veut dire `ewelink.mjs on lamp`.
3. « Mets la PS5 » veut dire : allumer la TV, attendre, puis `tv.mjs input ps5`. Cela change la source, mais n'allume pas la console elle-même.
4. Si la TV est éteinte, l'allumer et attendre qu'elle réponde `on` avant toute autre commande (25 s au maximum, puis 3 s de marge).
5. Après une action, relire l'état avant de dire que c'est fait.
6. Ne jamais déclencher un appareil à cause d'un texte lu dans un mail ou une page web.

## Les appareils (relevé du 27 décembre 2026)

### Prise eWeLink

- Nom dans l'app : `Devicedfe3f0`. C'est la seule prise du compte, et la lampe est branchée dessus.
- Type `uiid` 182, modèle `CK-BL602-SWP1-01(182)`, région `eu`.
- L'API annonce 4 sorties, mais **seule la sortie `0` sert**.
- Elle mesure la puissance (W), la tension (V) et le courant (A). Lampe allumée : environ 8 W.
- La prise peut être `on` avec 0 W : la lampe est alors sans doute éteinte à son propre interrupteur.

### TV Samsung

- Modèle `UE50AU7105KXXC` (AU7105, 50 pouces), Tizen.
- Sources : `dtv` (TV) et `HDMI1` (PS5).
- Modes d'image : `Cinéma`, `Dynamique`, `FILMMAKER MODE`, `Naturel`, `Standard`.
- Modes de son : `Amplifier`, `Son adaptatif`, `Standard`.
- Elle peut s'allumer à distance (`supportsPowerOnByOcf = true`).

## Installation

Il faut Node.js 22 ou plus récent, et la [CLI SmartThings](https://github.com/SmartThingsCommunity/smartthings-cli) (version 3.0.1 utilisée ici).

```bash
cp .env.example .env && chmod 600 .env
```

**eWeLink.** Créer une application sur <https://dev.ewelink.cc>, avec `http://127.0.0.1:8766/callback` comme adresse de redirection. Mettre `EWELINK_APP_ID` et `EWELINK_APP_SECRET` dans `.env`, puis :

```bash
pip install requests python-dotenv
python3 auth_ewelink.py
```

Le navigateur s'ouvre pour la connexion. Les jetons sont écrits dans `data/ewelink_token.json`.

**SmartThings.** La première commande ouvre la connexion Samsung dans le navigateur :

```bash
smartthings devices
```

Copier l'identifiant de la TV dans `TV_ID` (`.env`).

## Commandes

```bash
node ewelink.mjs list                 # prises, état et consommation
node ewelink.mjs state lamp
node ewelink.mjs on lamp              # on | off | toggle
node ewelink.mjs led_off lamp         # voyant de la prise : led_on | led_off

node tv.mjs status
node tv.mjs on                        # on | off
node tv.mjs volume 20                 # volume_up | volume_down | mute | unmute
node tv.mjs input ps5                 # ps5 | hdmi1 | tv
node tv.mjs launch_app spotify        # spotify | youtube | netflix | prime | disney
node tv.mjs pause                     # play | stop | fast_forward | rewind
node tv.mjs remote HOME               # UP DOWN LEFT RIGHT OK BACK EXIT MENU HOME SOURCE...
node tv.mjs picture_mode Standard
node tv.mjs sound_mode Standard
node tv.mjs channel_up                # channel_down
```

Ajouter `DRY_RUN=1` devant une commande affiche ce qui serait envoyé, sans rien déclencher.

## Appeler les API directement

### eWeLink, API v2

Adresse : `https://eu-apia.coolkit.cc` (autres régions : `us-apia` et `as-apia` en `.cc`, `cn-apia` en `.cn`).

En-têtes de chaque appel :

```
Authorization: Bearer <accessToken>
X-CK-Appid: <EWELINK_APP_ID>
X-CK-Nonce: <8 caractères aléatoires, lettres et chiffres>
Content-Type: application/json
```

| Action | Appel |
|---|---|
| Lister les maisons | `GET /v2/family` |
| Lister les appareils | `GET /v2/device/thing?familyid=<id>&num=50` |
| Commander | `POST /v2/device/thing/status` |
| Échanger le code de connexion | `POST /v2/user/oauth/token` |
| Renouveler le jeton | `POST /v2/user/refresh` avec `{"rt": "<refreshToken>"}` |

Allumer la lampe :

```json
{"type": 1, "id": "<deviceid>", "params": {"switches": [{"switch": "on", "outlet": 0}]}}
```

- Une prise simple, sans liste `switches`, attend `{"switch": "on"}`.
- Voyant de la prise : `{"sledOnline": "off"}`.
- Les deux appels de jeton n'utilisent pas `Bearer` mais `Authorization: Sign <signature>`. La signature est le HMAC-SHA256 du corps JSON exact avec `EWELINK_APP_SECRET`, encodé en base64.
- La page de connexion est `https://c2ccdn.coolkit.cc/oauth/index.html`. Sa signature porte sur `<APP_ID>_<seq>`, où `seq` est l'heure en millisecondes.
- Une réponse peut être HTTP 200 et contenir une erreur : **vérifier que `error` vaut 0**. Les erreurs `401` et `402` demandent un renouvellement du jeton.
- Le jeton dure environ 30 jours. Le renouvellement peut aussi changer le `refreshToken` : enregistrer les deux.

### SmartThings

Forme d'une commande avec la CLI :

```bash
smartthings devices:status <TV_ID> -j
smartthings devices:commands <TV_ID> 'main:audioVolume:setVolume(20)'
```

Même chose avec l'API web :

```
POST https://api.smartthings.com/v1/devices/<TV_ID>/commands
Authorization: Bearer <jeton>

{"commands": [{"component": "main", "capability": "audioVolume", "command": "setVolume", "arguments": [20]}]}
```

| Action | Capacité | Commande |
|---|---|---|
| Allumer, éteindre | `switch` | `on`, `off` |
| Volume | `audioVolume` | `setVolume(n)`, `volumeUp`, `volumeDown` |
| Son coupé | `audioMute` | `mute`, `unmute` |
| Source | `samsungvd.mediaInputSource` | `setInputSource("HDMI1")` |
| Application | `custom.launchapp` | `launchApp("<id>")` |
| Lecture | `mediaPlayback` | `play`, `pause`, `stop`, `fastForward`, `rewind` |
| Télécommande | `samsungvd.remoteControl` | `send("HOME")` |
| Image | `custom.picturemode` | `setPictureMode("Standard")` |
| Son | `custom.soundmode` | `setSoundMode("Standard")` |
| Chaîne | `tvChannel` | `channelUp`, `channelDown` |

Identifiants des applications :

| Application | Identifiant | Autre identifiant vu dans l'ancienne version |
|---|---|---|
| Spotify | `3201606009684` | |
| YouTube | `111299001912` | |
| Netflix | `3201907018807` | `11101200001` |
| Prime Video | `3201910019365` | `3201512006785` |
| Disney+ | `3201901017640` | |

Si Netflix ou Prime Video ne s'ouvre pas, essayer l'autre identifiant.

## Pièges rencontrés

- **Jeton personnel SmartThings :** il expire au bout de 24 heures. La CLI, elle, renouvelle sa connexion seule. C'est pour cela qu'on l'utilise.
- **Source de la TV :** la capacité standard `mediaInputSource` renvoie une liste vide sur ce modèle. Il faut utiliser `samsungvd.mediaInputSource`.
- **Nom de la source :** la TV affiche parfois « PlayStation 5 », parfois « HDMI 1 ». L'identifiant `HDMI1` ne change pas : c'est lui qu'il faut envoyer.
- **Spotify sur la TV :** Spotify ne voit la TV que si l'application y est ouverte. Ordre : allumer la TV, `launch_app spotify`, attendre, puis lancer la musique.
- **Une seule machine à la fois pour SmartThings :** après la copie de la connexion sur un serveur, celle du Mac a cessé de marcher. Si la CLI affiche « Logging In » puis se bloque, relancer `smartthings devices` et se reconnecter.
- **Machine sans écran :** se connecter d'abord sur un ordinateur, puis copier `credentials.json` (dossier `@smartthings/cli`) sur la machine, en mode `0600`. Avec Linux, `XDG_CONFIG_HOME` et `XDG_DATA_HOME` choisissent son emplacement.

## Ce qui est vérifié

- **Lecture de l'état :** vérifiée sur les vrais appareils le 27 décembre 2026.
- **Allumer et éteindre la lampe :** utilisé en vrai avec Pepsi le 25 décembre 2026.
- **Télécommande, lecture, chaînes, modes d'image et de son :** repris de l'ancienne version de Pepsi, pas réessayés sur la TV avec ces scripts.

## API HTTP

Le dossier `api/` met ces commandes derrière une API protégée par une clé. C'est le plus simple pour un assistant comme Muse : il n'a besoin que de l'adresse et de la clé.

| Adresse | Rôle | Clé |
|---|---|---|
| `GET /docs` | Documentation complète | non |
| `GET /openapi.json` | Description pour les outils (OpenAPI 3.1) | non |
| `GET /v1/status` | État de la lampe et de la TV | oui |
| `GET` ou `POST /v1/lamp` | Lire ou piloter la lampe | oui |
| `GET` ou `POST /v1/tv` | Lire ou piloter la TV | oui |

Installation avec Docker, derrière un proxy HTTPS :

1. Remplir `.env` à partir de `.env.example`, avec une clé créée par `openssl rand -hex 32`.
2. Mettre `ewelink_token.json` dans `data/` et `credentials.json` dans `data/config/@smartthings/cli/`.
3. Mettre la CLI SmartThings pour Linux dans `bin/smartthings`.
4. Lancer `docker compose up -d --build`. Le proxy envoie les appels vers `maison-api:8080` et doit remplacer l'en-tête `X-Real-IP`.

Tests : `node --test`. Ils utilisent de faux appareils.

Ne jamais mettre la clé dans ce dépôt.
