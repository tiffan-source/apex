## Technical Pool
- [] Ameliorer le store de loading
- [] Gross type de repetion pour les optimistiques update dans mes stores
- [] Gros pb d'affichage avec les select sur la modal d'edition de tache

## Features Pool
- [] Racourcis clavier pour creer un objectif
- [x] Validation pour la creation d'un objectif
- [] Checker une tache avec systeme de delay
- [] System d'onboarding pour les nouveaux utilisateurs
- [] Use primeng dock
- [x] List task et sub objectives fix padding
- [x] Checker les task
- [] Ajouter des icons pour les objectifs
- [] Ajouter une vue en arborescence pour les sous-objectifs (un graph de preference)
- [] donner la possibilite a mon ia de creer elle meme des sous-objectifs et des taches
- [x] Editer objectif et tache
- [x] Focus du jour et petite card sur la home page pour les stats

## Suivi de la migration Empreinte
Le détail est dans `docs/features/migration-empreinte.md`, § 11.

### Back-end (Apex Brain)
- [x] Le client appelle l'API d'Apex Brain : plus de librairie métier ni d'accès direct à Supabase, Firebase ou Gemini
- [x] `findObjectiveWithASpecificTaskId`, ordre du chargement, codes d'erreur de l'authentification, tour d'Akari bloqué : corrigés dans le serveur
- [x] Les longueurs de l'API (200 caractères pour un nom, 5 000 pour une description ou un pourquoi) arrêtent la saisie dans les formulaires
- [x] Déconnexion : « Me déconnecter », dans le menu « Réglages » (`POST /v2/auth/logout`, puis la session du navigateur se ferme)
- [x] Retirer une échéance : vider « Pour quand » dans les feuilles « Modifier » envoie `removeObjectiveDeadline`
- [x] Effacer un objectif, une étape ou un pas (`DELETE /v1/objectives/:id`, `DELETE /v1/tasks/:id`) : le geste en trois poids de la maquette « Effacer », sur les composants d'Empreinte 0.6.0
- [] Cas d'usage manquant : laisser filer (objectif, étape, pas)
- [x] Plus aucune règle métier dans le client : progression (états d'étape, prochain pas, objectif accompli), quadrant d'un pas et déplacement vers un quadrant retirés
- [x] Le client n'appelle plus que la v2 : l'arbre BFF et des commandes nommées, sans relecture après un geste accepté (ADR 0001)
- [] Apex Brain : tenir à jour le `done` des objectifs et des étapes, et le rendre après une commande sur un pas ; d'ici là, aucune étape n'apparaît faite
- [] Le focus du jour (`GET /v2/tasks/today-focus`, `whatIsTodayFocus`) : aucun écran ne s'en sert encore
- [] Apex Brain : rendre le quadrant de chaque pas dans l'arbre BFF ; puis réafficher la matrice et le quadrant des pas
- [x] Akari : le client suit le flux de l'assistant (`GET /v2/objectives/{id}/assistant/events`) : la réponse est lue dès qu'elle est annoncée, et un tour joué dans un autre onglet ou sur un autre appareil arrive à l'écran
- [] Apex Brain : le flux n'annonce que la réponse d'Akari ; tant qu'il ne porte ni la demande d'accord ni la fin d'un tour en panne, l'interrogation chaque seconde reste pendant un tour
- [x] Les rôles du compte (`standard`, `premium`, `admin`) : lus dans la session, écrits dans la coque (« Compte premium »), relus après un refus d'Akari
- [x] Le quota d'Akari : le refus (`AKARI_QUOTA_EXCEEDED`, `FORBIDDEN`) est dit par Akari dans le fil, avec la limite et le moment du retour
- [] Apex Brain : une lecture de ce que le compte peut encore envoyer à Akari ; aujourd'hui, seul un refus le dit
- [] Collaboration, Akari par participant, un flux par personne (`GET /v2/events`) : décidés dans Apex Brain (ADR 0012 à 0014), pas construits ; `ApiEventStream` servira au flux par personne
- [] L'application mobile : brancher les mêmes services (rôles, quota, flux)

L'intégration des rôles, du quota et du flux est décrite dans `docs/features/integration-apex-brain.md`.

### Empreinte, en amont (dépôt `empreinte-studio/empreinte`)
- [x] `motsAEviter` voit les mots accentués (0.6.0)
- [] `motsAEviter` ne connaît ni « erreur » ni les emoji
- [] `formaterAttente` pour une date future
- [x] Un composant « réplique » pour Akari : `e-conversation`, `ol[eFil]`, `li[eReplique]` (0.3.0)
- [] `ELienNav` ne pose la corne que pour `aria-current="page"`
- [] `e-menu` sans état choisi
- [] `e-menu` : près du bas de la fenêtre, il se déplie sous elle (sa position est choisie avant le rendu de ses entrées) ; sur ordinateur, le menu « Réglages » de la coque (thèmes, « Me déconnecter ») ne s'atteint qu'au clavier
- [] `e-matrice` : axes faux sous 640px, compte non personnalisable, titres figés
- [] `e-arete` : pas de brouillon, noms tronqués, pas d'id dans `choisir`, étape choisie non marquée
- [] `e-filtres` : pas de nom accessible par option (le libellé coupé est le seul nom du bouton)
- [x] Un style « prose » pour le Markdown, dans les répliques (0.3.0)
- [] `e-conversation` : dire aux lecteurs d'écran les répliques d'Akari qui arrivent (le fil n'est pas une région annoncée : seuls la ligne d'état et, dans Apex, la demande d'accord sont dites)
- [x] Un repli générique (`details[eRepli]`), une initiale de la personne (`e-initiale`), la légende de l'arête (`ul[eLegendeArete]`) (0.5.0)

### Client
- [] Contrôle visuel de chaque écran dans le navigateur (Jour, Nuit, 375px, clavier, `GardienSceau`), avec une session sur Apex Brain (local ou hébergé)
- [x] Un état de réussite ou d'échec propre à chaque action d'`ObjectiveStore` : `OptimisticWrites` rend l'issue de chaque geste au store, `requestStatus` ne dit que le chargement
- [x] Un état « injoignable » dans `ChatStore` : l'interrogation continue pendant une panne, la note de la coque le dit puis s'en va
- [x] Akari : un message refusé, ou qui n'est pas parvenu, revient dans la zone de réponse
- [] Décider du sort des 18 utilitaires `.ds-*` inutilisés (`apps/apex-client/src/styles/layout.css`)
