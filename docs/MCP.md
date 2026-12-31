# Ambassadeur Immo — MCP distant (ChatGPT et Claude)

Le serveur MCP Streamable HTTP est monté dans l'API Node existante :
`https://app.ambassadeur-immo.com/api/mcp`. Il utilise le SDK officiel MCP.
Aucun serveur de scraping supplémentaire, aucune clé Apify et aucun accès à la
boîte de réception ne sont nécessaires. Les demandes viennent du CRM existant.

## 1. Déploiement XCloud / VPS

Déployer la branche avec la nouvelle version API **et Admin**. Sauvegarder la
base avant d'appliquer le schéma (ne pas utiliser `--accept-data-loss`).
Le projet n'a pas d'historique de migrations Prisma versionné : utiliser la
procédure de synchronisation habituelle, ou depuis `packages/api` :

```sh
npx prisma db push
npx prisma generate
```

Utiliser le vrai `DATABASE_URL` du serveur. L'installation des nouvelles
dépendances est incluse dans le lockfile (`npm ci`).
Ne pas exécuter le seed en production et ne pas réinitialiser la base.
Builder l'admin (`npm run build --workspace=packages/admin`) et redémarrer
l'API selon le déploiement habituel. Ajouter dans les variables du serveur :

```dotenv
MCP_ENABLED=true
MCP_PUBLIC_ORIGIN=https://app.ambassadeur-immo.com

# Compte SMTP professionnel. Adapter à votre hébergeur mail.
MCP_SMTP_HOST=
MCP_SMTP_PORT=587
MCP_SMTP_USER=
MCP_SMTP_PASSWORD=
MCP_MAIL_FROM=
```

Port 587 : STARTTLS exigé ; port 465 : TLS immédiat. Les certificats sont
vérifiés, les identifiants restent sur le serveur. Le SMTP doit accepter
l'adresse d'expédition professionnelle configurée. Aucun email de test n'est
envoyé automatiquement. Tant que SMTP n'est pas configuré, la préparation des
brouillons fonctionne, mais le bouton d'envoi est indisponible.

### Reverse proxy

Le domaine doit être HTTPS et servir le site admin et l'API sur la même origine.
En plus de `/api/`, transmettre vers le même backend Node les routes de
découverte OAuth suivantes sans réécriture ni page SPA :

- `/.well-known/oauth-authorization-server`
- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-protected-resource/api/mcp`

Exemple à adapter à la configuration Nginx/XCloud réelle (ne pas dupliquer une
location existante ni se tromper de port) :

```nginx
location ^~ /.well-known/oauth-authorization-server {
  proxy_pass http://127.0.0.1:4000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
}
location ^~ /.well-known/oauth-protected-resource {
  proxy_pass http://127.0.0.1:4000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

Le proxy /api existant doit transmettre le header Authorization et ne jamais
mettre en cache les réponses MCP/OAuth. Pas de cache ni de challenge navigateur
sur ces routes côté proxy/CDN : les outils appellent le serveur depuis leurs
serveurs. Ne pas désactiver les protections générales de l'application.

Vérifications sans accès aux données clients :

```sh
curl -i https://app.ambassadeur-immo.com/api/mcp
curl -fsS https://app.ambassadeur-immo.com/.well-known/oauth-protected-resource/api/mcp
curl -fsS https://app.ambassadeur-immo.com/.well-known/oauth-authorization-server
```

La première réponse doit être 401 avec WWW-Authenticate et l'URL de découverte;
les suivantes doivent être des documents JSON. Si le MCP est désactivé : 503.

## 2. Ajouter le connecteur privé

- ChatGPT : activer le mode développeur / les connecteurs personnalisés si le
  compte et l'espace de travail l'autorisent. Ajouter un connecteur nommé
  Ambassadeur Immo, URL ci-dessus, OAuth, enregistrement dynamique (DCR).
- Claude : Paramètres > Connecteurs > Ajouter un connecteur personnalisé ;
  renseigner la même URL, OAuth, enregistrement automatique (DCR).
- Sur la page d'autorisation Ambassadeur Immo, utiliser votre compte admin
  existant puis cliquer explicitement sur Autoriser. Si nécessaire, ouvrir
  le lien de connexion dans un nouvel onglet et revenir sur la page.
- Par défaut, les seules redirections autorisées sont celles de ChatGPT et
  Claude web. Si le client indique une autre URI officielle exacte,
  ajouter cette URI à `MCP_OAUTH_REDIRECT_URIS` (liste séparée par virgules)
  et redémarrer l'API. Ne jamais autoriser un domaine générique.

Le serveur ne publie pas de plugin au catalogue public. La disponibilité des
connecteurs dépend de l'offre et des paramètres ChatGPT/Claude. Aucun jeton
admin ni mot de passe n'est partagé avec l'assistant.

## 3. Outils disponibles

| Outil | Fonction |
| --- | --- |
| lister_biens | Catalogue paginé avec filtres |
| consulter_bien | Fiche et données immobilières factuelles |
| creer_bien_brouillon | Crée une fiche à compléter, jamais publique |
| importer_photos_bkeys | Copie les images Bkeys dans un brouillon, sans doublons |
| lister_demandes | Liste des demandes nouvelles/à contacter par défaut |
| consulter_demande | Message, bien concerné et statut des brouillons |
| preparer_reponse_email | Enregistre une réponse à valider, sans l'envoyer |

Exemples de demandes : « Crée en brouillon un appartement T3 à Annemasse,
65 m², 310 000 €, ancien. » « Consulte les nouvelles demandes et prépare une
réponse personnalisée pour chacune, uniquement d'après les fiches du catalogue. »
Ne pas inventer d'information manquante. Les outils de création utilisent une
référence d'opération stable pour empêcher les répétitions involontaires.
Les brouillons de biens se retrouvent dans le menu Biens et restent masqués.

### Photos des biens Bkeys

L'outil `importer_photos_bkeys` prend l'identifiant du bien, son titre exact et
1 à 10 URL JPEG d'une même galerie du CDN Bkeys autorisé. Il télécharge et
convertit les photos en WebP dans `UPLOADS_DIR` (par défaut `uploads`), les
ajoute après les photos existantes et ne publie pas la fiche. Les redirections,
les autres hôtes et les fichiers trop volumineux sont refusés. Un réessai ne
crée pas de doublons. Cette évolution n'exige aucune migration Prisma ni nouvelle
dépendance ; redémarrer l'API puis actualiser le connecteur ChatGPT/Claude.

Pour les 14 brouillons importés le 31/12/2026, le manifeste vérifié des galeries
est dans `packages/api/scripts/bkeys-photos-2026-12-31.json`. En secours, depuis
`packages/api`, avec les mêmes variables et répertoire de stockage que l'API :

```sh
node scripts/import-bkeys-photos.js          # vérifie les titres et affiche les quantités
node scripts/import-bkeys-photos.js --apply  # télécharge puis associe les images
```

Ne pas lancer sur une autre base : les identifiants sont propres au catalogue
Ambassadeur Immo. Les fiches doivent rester en brouillon jusqu'au contrôle des
galeries. Le script ne modifie aucun autre champ et ne publie rien.

## 4. Envoyer une réponse

Dans **Réglages > Automatisations IA**, l'administrateur peut retrouver chaque
brouillon, vérifier le destinataire, modifier l'objet et le texte puis cliquer
sur « Valider et envoyer ». Le backend vérifie à nouveau le consentement, le
destinataire et le statut du brouillon, envoie via SMTP, et journalise l'email
dans le CRM. Le statut nouveau/à contacter devient contacté.
Un double clic ne renvoie pas le message ; en cas de timeout ou de résultat
incertain, le brouillon reste signalé à vérifier sans relance automatique.
Ne pas créer un autre brouillon pour le même message avant d'avoir vérifié les
journaux de messagerie. Aucun outil MCP ne permet l'envoi direct, la publication
ou la suppression. Les réponses entrantes arrivent dans la boîte de l'agence ;
ce module ne synchronise pas cette boîte.

## 5. Sécurité et exploitation

- Authentification OAuth code + PKCE S256, autorisation explicite par un
  administrateur, jetons opaques hachés, access token 1 h, refresh rotatif 30 j,
  audience et droits revérifiés sur chaque appel.
- Révocation depuis Réglages > Automatisations IA ; désactiver le module avec
  `MCP_ENABLED=false`. Les brouillons restent conservés.
- Les adresses email et téléphones ne sont pas transmis comme champs aux
  assistants. Le texte libre des demandes peut néanmoins contenir des données
  personnelles ; autoriser uniquement les comptes et espaces IA de l'agence,
  respecter le cadre RGPD applicable et traiter les messages comme non fiables.
- Seul un compte admin peut autoriser le MCP ou envoyer une réponse ; tous les
  accès métier restent indépendants des permissions des collaborateurs.
- Les données du catalogue, demandes, journal et brouillons restent dans MySQL.
  En cas de croissance, prévoir une purge périodique des codes OAuth expirés,
  sessions révoquées/expirées et enregistrements clients inutilisés conformément
  à la politique de conservation de l'agence. Surveiller les tentatives OAuth
  et les envois incertains. Ne jamais journaliser les tokens ou mots de passe.

Tests : `npm test --workspace=packages/api`. Les tests MCP n'appellent pas le
SMTP réel et ne modifient pas de données de production. Une validation en
production des redirections OAuth, du proxy et du SMTP reste nécessaire.
