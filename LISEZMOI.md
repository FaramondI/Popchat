# Livechat

Tes potes envoient une image, une vidéo, un son ou un texte : ça s'affiche sur l'écran de tous ceux qui ont l'overlay ouvert.

- `/` : la page pour envoyer
- `/overlay?key=MOTDEPASSE` : la page qui affiche (dans OBS : source « Navigateur », fond transparent).
  Sans le bon mot de passe, l'overlay ne reçoit rien.
- Seuls les fichiers envoyés sur le serveur sont affichés (pas de liens externes) :
  ainsi personne ne peut récupérer l'IP des spectateurs. 10 mauvais mots de passe = IP bloquée 15 min.
- La page d'envoi compresse les photos, garde les 12 derniers fichiers envoyés et tes favoris
  (sur l'appareil seulement) et indique combien de messages passent avant le tien.

## Appli Popchat (affichage par-dessus le bureau)

Le dossier `desktop/` contient une appli Windows : une fenêtre transparente, toujours au premier plan,
que les clics traversent, et qui affiche l'overlay sur tout l'écran.

- Installer : télécharger `Popchat-Setup-….exe` sur https://github.com/FaramondI/Popchat/releases/latest
  (à envoyer à tes potes). Ensuite l'appli **se met à jour toute seule** depuis les Releases.
  Windows SmartScreen va prévenir « éditeur inconnu » : *Informations complémentaires → Exécuter quand même*.
- Au premier lancement : entrer le mot de passe. Dans les réglages : écran, position, taille, durées, volume. « Enregistrer et tester » affiche un message de test chez toi seulement. Démarrer avec Windows est coché par défaut.
- Icône près de l'horloge : envoyer un truc, pause, recharger, démarrer avec Windows, réglages, quitter.
- **Ctrl+Alt+P** : pause / reprise (cache et coupe le son).
- **Ctrl+Alt+S** : passer le message en cours, sur ton écran seulement.
- Au démarrage du PC, l'appli attend que le serveur soit réveillé avant d'afficher quoi que ce soit.
- Ne s'affiche pas par-dessus un jeu en plein écran exclusif : mettre le jeu en « fenêtré sans bordure ».

Nouvelle version : augmenter `version` dans `desktop/package.json`, puis `cd desktop`, `npm install`, `npm run dist`.
Le chemin du dossier doit être court (moins de ~150 caractères), sinon le build échoue.
Sur GitHub : Releases → *Draft a new release* → tag `v1.x.y` → déposer les 3 fichiers de `desktop/dist/`
(`Popchat-Setup-1.x.y.exe`, `.blockmap`, `latest.yml`) → *Publish*. Les applis installées se mettent à jour seules.

## Réglages (variables d'environnement)

| Variable   | Rôle                                                  | Défaut |
|------------|-------------------------------------------------------|--------|
| `SECRET`   | mot de passe commun pour envoyer (vide = tout le monde, si pas de `FRIENDS`) | vide   |
| `FRIENDS`  | un mot de passe par pote : `Léo:mdp1,Sam:mdp2` (pseudo imposé, révocable un par un) | vide |
| `VIEW`     | code d'overlay : permet d'afficher, pas d'envoyer (pour OBS, à la place du mot de passe) | vide |
| `ADMIN`    | mot de passe streamer : boutons Passer / Tout vider, pas d'anti-spam | vide (désactivé) |
| `COOLDOWN` | secondes d'attente entre deux envois par personne     | 10     |
| `MAX_MB`   | taille max d'un fichier                               | 50     |
| `PORT`     | port du serveur                                       | 3000   |

Réglages de l'overlay dans l'adresse : `/overlay?key=MOTDEPASSE&volume=0.5&image=6&max=30&pos=bottom-right&size=50`
(volume de 0 à 1, durée d'une image en secondes, durée max d'une vidéo ou d'un son,
position : `center`, `top`, `bottom`, `left`, `right`, `top-left`, `top-right`, `bottom-left`, `bottom-right`,
taille max des images et vidéos en % de l'écran, de 20 à 100, `tts=1` lit les textes à voix haute,
`norm=0` coupe l'égalisation du volume).

Mot de passe solide : `node -e "console.log(require('crypto').randomBytes(12).toString('base64url'))"`

Les fichiers envoyés sont supprimés au bout d'1 h.

## Option 1 : sur ton PC + tunnel Cloudflare (gratuit, recommandé)

1. Installe cloudflared une fois : `winget install Cloudflare.cloudflared`
2. Lance le serveur :
   ```powershell
   $env:SECRET="mdp-potes"; $env:ADMIN="mdp-streamer"; node server.js
   ```
3. Dans un autre terminal :
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```
4. Donne l'adresse `https://….trycloudflare.com` à tes potes, avec le mot de passe `SECRET`.

Pas de compte, pas de limite de données. Ton PC doit rester allumé et l'adresse change à chaque lancement.

## Option 2 : Render (gratuit, sans ton PC)

1. Mets ce dossier sur un dépôt GitHub.
2. Sur render.com : New → Web Service → choisis le dépôt.
   Build command : `npm install`, Start command : `npm start`, plan Free.
3. Dans Environment, ajoute `SECRET` et `ADMIN`.

Limites du plan gratuit : le serveur s'endort après 15 min sans visite et met environ 1 min à se réveiller.
Pour le garder éveillé : sur cron-job.org (gratuit), une tâche toutes les 10 min sur `https://TON-ADRESSE.onrender.com/ping`.
Auto-Deploy : Settings → Build & Deploy → Auto-Deploy « On Commit ». Le volume de données gratuit est faible, et chaque vidéo est
téléchargée une fois par écran connecté. Les fichiers envoyés disparaissent à chaque redémarrage.
