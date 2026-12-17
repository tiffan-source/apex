# Apex Brain dans le client web : rôles, quota d'Akari et flux de l'assistant

État des lieux du 17 décembre 2026 et plan d'intégration, validé le même jour. Ce document dit ce qu'Apex Brain a ajouté depuis le portage du client web, ce que le client en fait, et ce qui reste ouvert. Le contrat de l'API fait foi : `docs/api.md` et les ADR du dépôt `tiffan-source/apex-brain`.

## 1. En bref

Le client web était à jour des commandes v2, de l'arbre BFF, de l'effacement et de l'activité d'Akari (9 novembre 2026). Depuis, le serveur a reçu les rôles, le quota d'Akari, un flux d'événements (SSE) et des écritures ciblées. Tout est en production (Render, commit `920d3b2` d'Apex Brain, le 17 décembre).

- **Un défaut était visible.** Quand le serveur refusait un message pour quota atteint, l'écran disait « Je n'arrive pas à te répondre pour l'instant. Vérifie ta connexion, puis recharge la page. » et le message écrit disparaissait. La personne croyait à une panne.
- **Le flux complète l'interrogation, il ne la remplace pas.** Il annonce seulement la réponse d'Akari. Ce que fait Akari pendant un tour, une demande d'accord et une panne se lisent toujours en interrogeant l'état chaque seconde : c'est le contrat du serveur.
- **La collaboration n'est pas à brancher.** Elle est décidée (ADR 0012 à 0014 d'Apex Brain), pas construite : aucune de ses routes n'existe.

L'intégration tient en cinq lots, une pull request chacun : le quota d'Akari, les rôles, le flux, l'alignement de la documentation, puis deux rattrapages plus anciens (la déconnexion, le retrait d'une échéance). Aucun ne touche au serveur ni à Empreinte.

## 2. Ce qu'Apex Brain a ajouté

| Chantier | Fusionné le | Ce qu'un client voit | Décision |
| --- | --- | --- | --- |
| Rôles | 12 novembre (`standard` le 18) | `roles` dans `user` à la connexion, à l'inscription, au renouvellement et sur `/v2/auth/me` ; `403 FORBIDDEN` sur une route réservée | [ADR 0008](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0008-roles.md) |
| Quota d'Akari | 15 décembre | `403 AKARI_QUOTA_EXCEEDED` à l'envoi d'un message, avec `details { limit, used, window, resetsAt }` | [ADR 0009](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0009-droits-akari.md) |
| Flux de l'assistant | 15 décembre | `GET /v2/objectives/{id}/assistant/events` : l'événement `turn.succeeded { replyMessageId }` | [ADR 0010](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0010-runtime-des-workflows-et-bus-d-evenements.md) |
| Écritures ciblées | 17 décembre | `moveTask` limité à l'arbre du pas ; un élément effacé ne réapparaît plus | [ADR 0011](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0011-ecritures-ciblees-et-pas-dans-son-arbre.md) |

### Rôles

- Trois rôles : `standard`, `premium`, `admin`. Tout compte reçoit `standard` ; un compte sans rôle n'a accès à rien.
- Une seule route est réservée : l'envoi d'un message à Akari, ouverte aux trois rôles.
- Les rôles sont lus dans le jeton d'accès. Un rôle donné ou retiré compte au renouvellement suivant, une heure au plus tard.
- Premium se donne à la main, par SQL ou par l'API d'administration de Supabase. Aucun parcours d'achat n'existe.

### Quota d'Akari

- Chaque rôle a une règle : une limite de messages sur une fenêtre `total`, `day` ou `month`, calendaire et en UTC.
- Règles de départ : 3 messages au total pour `standard`, illimité pour `premium` et `admin`. Avec plusieurs rôles, la règle la plus généreuse l'emporte.
- Les règles vivent dans Firestore et se règlent à chaud, sans déploiement.
- Seul un tour réussi compte : un message auquel Akari a répondu.
- Aucune route ne donne le quota restant. Un client n'apprend la limite qu'au refus.
- Sans règle pour aucun de ses rôles, la personne reçoit `403 FORBIDDEN`.

### Flux de l'assistant

- Il s'ouvre avec `Authorization: Bearer`. L'`EventSource` des navigateurs n'envoie pas cet en-tête : il faut un lecteur à base de `fetch`. Le CORS du serveur n'accepte que les en-têtes `Authorization` et `Content-Type` : ni `Last-Event-ID`, ni `Cache-Control`.
- À l'ouverture, le serveur donne un délai de reconnexion de 3 s (`retry`). Il écrit ensuite un commentaire `ping` toutes les 25 s.
- Il ne porte ni l'état, ni les étapes du tour, ni la demande d'accord, ni les pannes.
- Rien n'est rejoué. Après une coupure, le client se reconnecte et relit l'état.
- Refus avant tout flux, en JSON : `401` sans jeton valable, `404 CONVERSATION_NOT_FOUND` pour l'objectif d'une autre personne ou pour une étape.
- Le serveur tourne sur une seule instance : un flux n'annonce que les tours joués sur elle.

### Écritures ciblées

- Chaque commande écrit un seul élément, et seulement les champs qu'elle change. Deux gestes sur des champs différents ne s'écrasent plus ; sur le même champ, le dernier écrit l'emporte.
- Un pas ne sort plus de son arbre : une destination hors de l'arbre répond `404 OBJECTIVE_NOT_FOUND`.
- C'est le prérequis de la collaboration.

## 3. Décidé côté serveur, pas encore construit

Trois décisions du 16 décembre sont au statut « proposé » : aucune de leurs routes n'existe dans le code. Il n'y a rien à brancher pour l'instant.

| Décision | Ce qu'elle apportera | Ce qu'un client devra faire |
| --- | --- | --- |
| [ADR 0012](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0012-collaboration-sur-un-objectif.md), collaboration | Partager un objectif principal en lecture ou en écriture : sept commandes (inviter, annuler, changer le droit, retirer, quitter, accepter, refuser) et trois lectures BFF | Les écrans de partage et d'invitation, les objectifs partagés, les refus `WRITE_RIGHT_REQUIRED` et `OWNER_ONLY` |
| [ADR 0013](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0013-akari-par-participant.md), Akari par participant | Une conversation et un quota par participant | Presque rien : le contrat de la conversation ne change pas |
| [ADR 0014](https://github.com/tiffan-source/apex-brain/blob/main/docs/adr/0014-temps-reel-un-flux-par-personne.md), un flux par personne | `GET /v2/events` : quatre signaux (`tree.changed`, `participants.changed`, `invitations.changed`, `access.changed`) | Relire ce que le signal désigne |

Deux choix de l'intégration préparent ce terrain. Le lecteur de flux (`ApiEventStream`) sert tel quel à `GET /v2/events`. Les rôles arrivent dans le client, car inviter sera réservé à `premium` et `admin`.

## 4. Ce que le client en fait

Les chemins sont donnés à partir de `apps/apex-client/src/`.

### Lot 1 : le quota d'Akari

Un refus du compte n'est pas une panne : Akari le dit lui-même, là où la personne regarde.

- **Contrat.** `ApiError` garde le détail d'un refus quand c'est un objet (`data` ; `details` reste la liste des champs refusés d'un `VALIDATION_ERROR`). `akariQuotaOf(error)` rend `{ limit, used, window, resetsAt }`, ou rien si le détail manque ou est mal formé (`chore/api/api-error.ts`).
- **La phrase.** `akariQuotaPhrase` (`app/objective/akari/quota.mapper.ts`) écrit la limite que le serveur a rendue, puis le moment du retour dans le fuseau de la personne : minuit UTC n'est pas minuit chez elle.
- **À l'écran.** Sur `AKARI_QUOTA_EXCEEDED` ou `FORBIDDEN`, une réplique d'Akari sans bouton se pose à la suite des messages (`ChatStore.quotaRefusal`) ; elle est annoncée aux lecteurs d'écran, et la note de la coque ne s'en mêle pas. Elle part au prochain message accepté, ou quand le quota se relève. Tant qu'elle est là, Akari n'invite plus à proposer des étapes ou des pas.
- **Le message n'est plus perdu.** Tout message refusé revient dans la zone de réponse, devant ce que la personne a écrit depuis : quota, tour déjà en cours, message trop long, trop de messages à la suite, et message qui n'est pas parvenu.
- **La zone de réponse reste ouverte.** Le serveur est seul juge du prochain envoi : une règle peut changer à chaud, et le client ne compte rien.

| Cas | Ce que dit Akari |
| --- | --- |
| Fenêtre `total` | « Ton compte me permet 3 réponses, et je te les ai données. » |
| Fenêtre `day` | « Ton compte me permet 10 réponses par jour, et je te les ai données. Je te retrouve demain à 1 h. » |
| Fenêtre `month` | « Ton compte me permet 50 réponses par mois, et je te les ai données. Je te retrouve le 1er janvier à 1 h. » |
| Une seule réponse permise | « Ton compte me permet 1 réponse, et je te l'ai donnée. » |
| `FORBIDDEN`, limite à 0, ou détail illisible | « Ton compte ne me permet pas de te répondre pour l'instant. » |

Le brouillon vit dans `ChatStore` (`draft`, nourri par `(brouillonChange)` d'`e-conversation`), et `akari.ts` le pousse dans le composant par un effet. Une liaison de gabarit (`[brouillon]` ou `[(brouillon)]`) n'y suffit pas : la zone se vide à l'envoi, et un message rendu avant que l'écran se soit redessiné (le même texte qu'avant l'envoi) n'y reviendrait pas.

### Lot 2 : les rôles

- **Contrat.** `ApiRole` (`standard`, `premium`, `admin`) et `ApiUser.roles` (`chore/api/api.models.ts`). `ApiSession` ne garde que les rôles que ce client connaît (`knownRoles`). Une session gardée dans le navigateur avant les rôles reste ouverte, sans rôle jusqu'à son renouvellement.
- **Dans les stores.** `SessionStore.roles()` et `hasRole()`. Aucun écran ne s'ouvre ni ne se ferme d'après un rôle : le serveur reste seul juge.
- **Dans la coque.** Sous le nom de la personne, sur une ligne à lui : « Compte standard », « Compte premium » ou « Compte admin », d'après son rôle le plus étendu (`accountLabel`, `chore/mapper/person.mapper.ts`). Rien ne s'écrit sans rôle connu. Sous 760px, ce bas de navigation n'est pas affiché.
- **Un passage premium sans se reconnecter.** Après un refus `AKARI_QUOTA_EXCEEDED` ou `FORBIDDEN`, `SessionStore.renewRoles()` renouvelle la session une fois ; si les rôles ont changé, le message repart seul, une seule fois, et c'est cette seconde réponse qui compte. Pas plus d'un renouvellement par minute pour cela : l'API en accepte peu (dix par minute et par adresse par défaut), connexion comprise.

### Lot 3 : le flux de l'assistant

- **Un lecteur générique**, `chore/api/event-stream.ts`. `eventStreamParser` lit le format `text/event-stream` au fil de l'eau (événement, id, données, commentaires, `retry` ; fins de ligne LF, CRLF ou CR ; un morceau peut s'arrêter n'importe où). `ApiEventStream.follow(path)` suit un flux de l'API pour la personne connectée, hors de la zone d'Angular.
- **Le jeton** est celui de la personne abonnée, renouvelé s'il expire bientôt, jamais envoyé ailleurs qu'à l'API. Un `401` renouvelle la session puis rouvre le flux, une fois. Un autre refus (`403`, `404`) ou la fin de la session terminent le flux.
- **Les coupures.** Le flux est rouvert après le délai donné par le serveur (3 s, borné entre 1 s et 30 s) ; tant que l'ouverture n'aboutit pas, l'attente double jusqu'à 30 s. Sans rien reçu pendant 60 s, soit deux `ping` manqués, la connexion est tenue pour morte et rouverte.
- **`AssistantApi.events(objectiveId)`** rend `connected` (ouvert, ou rouvert après une coupure) et `turn.succeeded`. Un événement que ce client ne connaît pas est ignoré.
- **Quand il est ouvert.** Tant que l'écran d'Akari est affiché et l'onglet visible : un onglet caché ferme sa connexion et la rouvre au retour. Ses pannes ne sont jamais signalées à la personne.
- **L'interrogation chaque seconde ne change pas** pendant un tour : elle seule donne ce que fait Akari, la demande d'accord et les pannes. Sans flux, tout marche comme avant.

| Ce qui arrive | Ce que fait `ChatStore` |
| --- | --- |
| `turn.succeeded` pendant un tour lancé ici | Lit l'état tout de suite, sans attendre l'interrogation suivante |
| `turn.succeeded` pour une réponse déjà affichée (l'interrogation a été plus rapide) | Rien |
| `turn.succeeded` alors que l'écran croyait Akari au repos, ou attendait un accord | Le tour, ou sa fin, s'est joué ailleurs : lit l'état, relit la conversation et recharge les objectifs (`AkariWritesStore.reloadAfterTurnElsewhere`) |
| Le flux se rouvre après une coupure, ou l'onglet revient à l'écran | Relit l'état ; un tour joué entre-temps est rattrapé de la même façon, un tour en cours ailleurs est suivi jusqu'à sa fin |
| Un envoi refusé par `WORKFLOW_BUSY`, un accord refusé par `NO_PENDING_PERMISSION` | Un tour se joue ailleurs, même sans flux : à sa fin, la conversation et les objectifs sont relus |

Un tour trouvé en cours à l'ouverture de l'écran n'est pas « joué ailleurs » : la conversation et les objectifs viennent d'être lus, et la suite se joue ici.

### Lot 4 : les alignements

- Les commentaires de `MoveTaskBody`, d'`ObjectivesApi.moveTask`, de `WriteQueue` et de la feuille « Modifier le pas » ne disent plus que le serveur réenregistre un arbre entier. La file d'écritures reste : elle garde l'ordre des gestes, car sur un même champ le dernier écrit l'emporte.
- `CLAUDE.md`, `docs/technical/data-flow.md`, `TODO.md`, le cahier de migration et le skill `frontend-ui` décrivent les rôles, le quota et le flux.
- Ce document entre dans le dépôt.

### Lot 5 : deux rattrapages

Ils ne viennent pas des nouveautés du serveur : ils attendaient leur geste depuis le portage.

- **Déconnexion.** « Me déconnecter » est la dernière entrée du menu « Réglages », après un séparateur, dans le bas de la navigation comme sur mobile. `SessionStore.logout()` appelle `POST /v2/auth/logout` avec le jeton de la personne (renouvelé s'il le faut : c'est la session du serveur qui se ferme), puis ferme la session du navigateur, que le serveur ait répondu ou non, au bout de 4 s au plus. `provideSessionEndRedirect` ramène alors à la connexion, dans cet onglet et dans les autres. Si une autre personne s'est connectée entre-temps dans un autre onglet, sa session ne se ferme pas. Sur ordinateur, le menu du bas de la navigation se déplie aujourd'hui sous la fenêtre (un défaut d'`e-menu` dans Empreinte 0.6.0, § 7) : « Me déconnecter » s'y atteint au clavier, pas à la souris, tant qu'Empreinte ne l'a pas corrigé. Sous 760px, le menu du bandeau s'ouvre dans la fenêtre.
- **Retirer une échéance.** Dans les feuilles « Modifier l'objectif » et « Modifier l'étape », « Pour quand » est facultatif : vider le champ envoie `removeObjectiveDeadline`, et l'aide du champ le dit quand une date est posée. Un champ laissé tel quel n'envoie plus rien pour l'échéance. Une date laissée incomplète n'est pas un champ vidé : le navigateur la signale, la feuille écrit « Cette valeur n'est pas lisible. Vérifie ce que tu as écrit. » et n'enregistre rien. La phrase « Pour l'instant, un horizon ne se retire pas. » a disparu.

## 5. Les décisions

Huit choix ont été proposés avec le plan ; les huit recommandations ont été retenues le 17 décembre 2026.

| Décision | Retenu | Écarté |
| --- | --- | --- |
| Où Akari dit que le quota est atteint | Une réplique dans le fil, là où la personne regarde | La note de la coque, comme les pannes |
| Les phrases du quota | Celles du lot 1 | |
| Le type du compte dans la coque | Écrit sous le nom | Ne rien afficher |
| Renouveler la session après un refus | Oui, une fois, pour prendre un rôle neuf | Attendre le renouvellement normal, une heure au plus |
| Le flux quand l'onglet est caché | Fermé, puis rouvert au retour | Gardé ouvert |
| Les deux rattrapages (lot 5) | Embarqués, en dernier | Laissés pour plus tard |
| La CI | Corrigée dans une première pull request | Laissée en panne |
| Le découpage | Une pull request par lot | Une seule pull request |

Fermer le flux d'un onglet caché a une raison de plus en développement : l'API locale répond en HTTP/1.1, où le navigateur n'ouvre que six connexions par hôte, et chaque flux en tient une.

## 6. Ce qui reste vrai, et qu'il faut savoir

- **Le client n'apprend la limite qu'au refus.** Aucune route ne donne ce qui reste : à la réouverture de l'écran, Akari invite de nouveau, même si le quota est atteint.
- **Un rôle neuf se lit au renouvellement de la session** : après un refus d'Akari (une fois par minute au plus), ou au renouvellement normal du jeton (une heure au plus). Le type du compte écrit dans la coque suit.
- **Le flux n'annonce pas le début d'un tour.** Un tour lancé ailleurs n'apparaît ici qu'à sa fin, sauf si la personne tente d'écrire pendant ce temps : le refus (`WORKFLOW_BUSY`) fait suivre ce tour par cette page.
- **Le flux n'est pas rejoué, et le serveur n'a qu'une instance.** Chaque réouverture relit l'état ; le jour où l'API tournera sur plusieurs instances, un flux pourra manquer un tour joué sur une autre.
- **Une réplique de quota à fenêtre lointaine** (plus de 24 jours avant le retour) ne s'efface pas d'elle-même : elle part au prochain message accepté, ou à la réouverture de l'écran.

## 7. Vérifier

Chaque lot passe les contrôles du dépôt : `npx nx run-many -t lint typecheck vite:test build`.

Les tests unitaires couvrent les phrases du quota par fenêtre et par fuseau, les refus dans `ChatStore`, le brouillon rendu (y compris un refus arrivé avant que l'écran se redessine), la lecture tolérante des rôles, le libellé du compte, le renouvellement suivi d'un seul nouvel envoi, la lecture du flux (trames coupées, CRLF, commentaires, `retry`), son jeton, ses réouvertures et ce qui le termine, puis les réactions de `ChatStore` à chaque annonce. `testing/fake-stream-fetch.ts` joue le serveur d'un flux dans les tests.

Contrôle dans le navigateur fait le 17 décembre 2026, les cinq lots réunis, dans un Chrome piloté par Playwright, contre Apex Brain lancé en local sur ses doublures en mémoire (celles de ses tests, `apps/api/test/support/test-app.ts` : les rôles y sont lus dans le jeton comme avec Supabase, et une IA de doublure répond après un délai) :

- **Quota.** Trois messages acceptés avec un compte `standard`, le quatrième refusé : la réplique d'Akari dans le fil, le message revenu dans la zone de réponse restée ouverte, aucune note dans la coque, et l'application n'écrit rien dans la console. Les phrases des fenêtres `day` et `month`, celle d'un compte sans règle, puis un message accepté de nouveau quand la fenêtre repart.
- **Rôles.** « Compte standard » sous le nom. Le compte passé premium côté serveur : l'envoi suivant, une minute après le premier refus, renouvelle la session et repart seul, et la coque écrit « Compte premium ». Une session gardée sans rôles reste ouverte.
- **Flux.** La réponse est lue à l'annonce : sur un tour de 2,4 s, affichée après 2,4 s avec le flux, 3,1 s sans lui. Un tour joué dans un second onglet arrive dans le premier au même instant, conversation et objectifs relus ; une étape acceptée dans un onglet arrive sur l'arête de l'autre. L'onglet caché ferme son flux et le rouvre à son retour. Au repos, un seul flux reste ouvert plus d'une minute, sans autre requête. Flux coupé, l'interrogation suffit, sans note.
- **Échéance.** Vider « Pour quand » n'envoie que `remove-deadline`, pour l'objectif puis pour une étape, et l'horizon ne revient pas au rechargement. Une date incomplète n'envoie rien, et le champ le dit.
- **Déconnexion.** Au clavier sur ordinateur, à la souris à 375px : `POST /v2/auth/logout`, retour à la connexion dans les deux onglets, l'ancien jeton refusé par le serveur. Serveur muet, la session du navigateur se ferme après 4 s.
- En Jour et en Nuit, à 1440 et à 375px, sans débordement horizontal.

Trois défauts trouvés et corrigés : le type du compte était coupé après « Compte » dans la colonne du nom (il a maintenant sa ligne) ; un refus du compte s'écrivait dans la console comme une panne ; l'heure du retour pouvait se couper entre le nombre et son « h » (ses espaces sont insécables).

Un défaut trouvé et laissé, parce qu'il vient d'Empreinte : sur ordinateur, le menu « Réglages » du bas de la navigation se déplie sous la fenêtre. `e-menu` (0.6.0) choisit sa position avant de rendre ses entrées ; vide, le panneau tient sous le bouton, et rien ne le replace ensuite. Les thèmes et « Me déconnecter » ne s'y atteignent donc qu'au clavier. C'était déjà vrai pour le choix du thème avant ce chantier (mesuré sur `main`). Le correctif est à faire dans Empreinte : recalculer la position du menu une fois ses entrées rendues.

Non vérifié : une vraie réponse d'Akari (Gemini), Supabase, le serveur hébergé (ses lenteurs, un flux coupé par l'hébergeur ou un proxy), Firefox et Safari, un lecteur d'écran.

Hors de portée d'un poste de développement : les règles `akari-rules` du Firestore de production, à vérifier dans la console.

## 8. Hors périmètre et suites

L'intégration ne touche ni au serveur, ni au mobile, ni à ce que le serveur n'a pas encore construit.

- **Pas construit côté serveur** : la collaboration, Akari par participant et `GET /v2/events` (§ 3).
- **Écarté par le périmètre V1** : le focus du jour et la matrice (`docs/features/migration-empreinte.md`, § 3).
- **Dans Empreinte** : `e-menu` doit recalculer sa position une fois ses entrées rendues (§ 7). D'ici là, sur ordinateur, les réglages du bas de la navigation (thème, déconnexion) ne s'atteignent qu'au clavier.
- **Ensuite** : l'application mobile, sur le même contrat.

Trois suggestions pour le serveur :

- Une lecture du quota restant. Le client pourrait dire la limite avant le refus.
- Annoncer par le flux la demande d'accord et la fin d'un tour en panne. L'interrogation pourrait alors s'espacer.
- Tenir à jour le `done` des étapes et des objectifs, que le client attend déjà.

## Sources

- Apex Brain, `main` au commit `920d3b2` : `docs/api.md`, `docs/plan.md`, les ADR 0008 à 0014, et le code de `apps/api/src/assistant`, `libs/akari-access` et `libs/user`.
- Client web, `main` au commit `ac3b75a` : `CLAUDE.md`, `TODO.md`, le cahier de migration, et le code de `apps/apex-client/src/chore/api` et de `app/objective/akari`.
- Render : le service `apex-brain`, déploiement en ligne du 17 décembre 2026 à 07:18 UTC.
