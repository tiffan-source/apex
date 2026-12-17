# Migration d'Apex vers Empreinte

Ce document est le cahier de la migration du client Apex de PrimeNG vers le design system **Empreinte** (`@empreinte-studio/angular` et `@empreinte-studio/tokens`), en suivant les maquettes « Apex » et le périmètre V1 décidé le 19 octobre 2026. Il fait autorité pour tous ceux qui travaillent sur la branche `feat/rebrand-empreinte`.

## 1. Le contrat

- **Seul le client change.** On ne touche ni au domaine ni à l'infrastructure : `libs/objective`, `libs/chat`, `libs/ai`, `libs/gemini`, `libs/supabase`, `libs/firebase`, `libs/chore`, `libs/auth`, `worklfows/`, `apex-library/`, `supabase/` restent intacts. On peut modifier : `apps/apex-client/**`, `.claude/**`, `CLAUDE.md`, `docs/**`, `package.json` et `package-lock.json` (dépendances front uniquement). Depuis le 29 octobre 2026, ce domaine et cette infrastructure vivent dans Apex Brain (dépôt `tiffan-source/apex-brain`) : le client appelle son API (§ 11).
- **PrimeNG part entièrement** : `primeng`, `@primeuix/themes`, `primeicons`, le preset, les toasts, les `pi pi-*`.
- **L'identité vient d'Empreinte, la mise en page est celle d'Apex.** Les composants Empreinte et ses 8 styles typographiques donnent l'apparence ; la mise en page d'Apex vit dans Apex, dans la feuille de chaque composant (`styleUrl`) et dans les utilitaires partagés `.ds-*` (`apps/apex-client/src/styles/layout.css`). Pendant la migration, Apex n'avait aucun CSS propre et tout passait par la couche `libs/design-tokens` ; elle a été répartie dans les composants le 25 octobre 2026.
- Si une fonctionnalité des maquettes exige le back-end, elle attend : on ne la simule pas avec des données inventées.

## 2. Les sources

| Source | Où |
| --- | --- |
| Maquettes (canvas « Apex ») | `project/*.dc.html` du canvas https://claude.ai/artifact/E59CU8bjiq7EhNft2hZHCy. Page V1 : `Objectifs`, `Arete`, `Matrice`, `Akari`. Page « Hors V1 » : `Main` (Aujourd'hui), `Carnet`, `Palier`. |
| Brand book Empreinte | design system « Empreinte » https://claude.ai/artifact/QBkmtgtj9oKk8xdJPb2QNe (`project/README.md`, `project/components/*/README.md`) |
| Périmètre V1 | doc « Apex — périmètre V1 » https://claude.ai/artifact/3mEAfVqPMbkSquRS6Ge3tg |
| Librairie | `node_modules/@empreinte-studio/angular` (types dans `types/`), `node_modules/@empreinte-studio/tokens/dist` ; dépôt https://github.com/empreinte-studio/empreinte (sources, vitrine `apps/vitrine`) |
| Catalogue des composants | `.claude/skills/frontend-ui/references/catalogue-empreinte.md` |

## 3. Le périmètre V1

Apex V1 fait une seule chose : mener un objectif jusqu'au sommet. Quatre écrans, deux entrées de menu. Akari n'est plus un lieu mais un geste.

| Écran | Route | Remplace | Maquette |
| --- | --- | --- | --- |
| Objectifs (accueil) | `/` | Tableau de bord (`board`) | `Objectifs` |
| Nouvel objectif | `/objectifs/nouveau` | modale `create-objective` | `Akari` (phase brouillon) |
| Objectif · l'arête | `/objectifs/:id` | `objective-overview` | `Arete` |
| Akari pour un objectif | `/objectifs/:id/akari` | tiroir `chat` | `Akari` (conversation) |
| La matrice (retirée en attendant l'API, § 4) | ~~`/matrice`~~ | `matrix` | `Matrice` |
| Connexion | `/auth` | page d'authentification | aucune : même langue que les autres écrans |

Redirections : `/objective/:id` → `/objectifs/:id` ; `/matrice`, `/matrix` et `/focus` → `/` tant que la matrice attend l'API.

**Ce qui sort de l'interface**, par décision du périmètre V1 : l'écran Focus du jour (le quadrant « Maintenant » de la matrice devait jouer ce rôle ; la matrice attend l'API, § 4), les cartes de statistiques du tableau de bord, les toasts.

**Ce qui attend le back-end** (aucun cas d'usage n'existe) : laisser filer un objectif, une étape ou un pas ; la pause et la reprise ; les domaines de vie ; les échéances des pas ; les empreintes et les paliers. Les maquettes qui les montrent sont suivies sans ces éléments.

## 4. Le vocabulaire et les données

Cinq mots : **objectif, étape, pas, arête, laisser filer**. L'interface s'arrête à trois niveaux ; le modèle, lui, ne change pas.

| Interface | Modèle | Règle |
| --- | --- | --- |
| Objectif | objectif racine (`parentId === null`) | |
| Étape | sous-objectif **direct** d'un objectif | Les étapes sont indépendantes : aucun ordre entre elles, aucun numéro, aucune n'en attend une autre. Le tri du chargement garde seulement l'affichage stable (§ 11, Back-end). Les sous-objectifs plus profonds ne sont pas montrés : leurs pas comptent dans leur étape de premier niveau. |
| Pas | tâche | Les pas sont indépendants, comme les étapes. Un pas posé directement sur l'objectif (sans étape) apparaît dans un groupe « Pas sans étape », avec l'invitation à le ranger dans une étape. Tout nouveau pas appartient à une étape. |
| Horizon | `dueDate` | « Jusqu'en mai », ou « Jusqu'en mai 2027 » si l'année n'est pas l'année en cours. |
| Pourquoi | `why` | Écrit en `voix`, entre « ». |

**Progression et quadrants : des règles d'Apex Brain**. Le client ne les calcule pas : ce que l'API rend, il l'affiche ; ce qu'elle ne rend pas, les écrans ne le montrent pas. Elle rend l'état des étapes et des objectifs (`done`). Elle ne rend pas encore le quadrant d'un pas : la matrice est retirée (2 novembre 2026), et les règles de quadrant ci-dessous sont celles que le serveur doit porter.

**État d'une étape** : *faite* ou *à faire*, rien d'autre. C'est l'API qui le dit (`done` dans l'arbre de `GET /v2/bff/objective-tree`, ou dans ce que rend une commande) : le client l'affiche sans le calculer, et ne relit pas l'arbre après un geste accepté (`docs/adr/0001-pas-de-relecture-apres-un-geste-accepte.md`). Pour l'instant, la v2 laisse le `done` d'une étape et d'un objectif à `false` : aucune n'apparaît faite. Il n'y a ni étape « en cours » ni « prochain pas » : aucune étape, aucun pas ne passe avant un autre, et l'écran n'ouvre aucune étape de lui-même.

**Objectif accompli** : l'API le dit fait (`done`). Les objectifs accomplis passent dans une liste repliée « Accomplis ».

**Quadrants** (à rendre par l'API pour chaque pas) :

| `EisenhowerCategory` | Quadrant Empreinte | Titre |
| --- | --- | --- |
| `DO` | `maintenant` | Maintenant |
| `SCHEDULE` | `planifier` | À planifier |
| `DELEGATE` | `confier` | À confier |
| `DELETE` | `laisser-filer` | À laisser filer |

Un pas se range seul dans son quadrant, d'après son importance et son urgence : on ne le déplace pas depuis la matrice, ni par glisser-déposer, ni par un menu. Pour qu'il change de quadrant, on modifie ses niveaux depuis son objectif, dans la feuille « Modifier le pas ». Apex Brain n'a donc pas de cas d'usage « déplacer un pas vers un quadrant » à créer.

**Les niveaux d'un nouveau pas** : importance 3 (« Important »), urgence 2 (« Pas urgent ») (`NEW_TASK_LEVELS`, `apps/apex-client/src/chore/constants/task.constante.ts`), choisis d'avance dans la feuille « Ajouter un pas » ; la personne les change. C'est la valeur de départ d'un formulaire, pas une règle : le quadrant qui en découle sera celui que rend Apex Brain (avec les règles ci-dessus, « À planifier », dont le brand book d'Empreinte fait « le cœur de la progression »).

## 5. Akari, un geste

- **Nouvel objectif** (`/objectifs/nouveau`) : la mise en page de la maquette `Akari`. À gauche, Akari pose ses questions en `voix` (« Qu'est-ce que tu veux construire ? », « Pourquoi est-ce que ça compte pour toi ? », « Pour quand ? ») et la personne répond dans des champs. À droite, le **brouillon** se met à jour en direct : « Brouillon · pas encore enregistré ». **Rien n'est enregistré** avant « Je m'y engage » (le bouton sceau de l'écran), qui crée l'objectif puis ouvre Akari sur cet objectif.
- **Akari pour un objectif** (`/objectifs/:id/akari`) : la vraie conversation (le workflow existant, inchangé). À gauche, le composant `e-conversation` d'Empreinte (depuis la 0.3) : les répliques, Akari en `voix` signé `AKARI`, la personne en `corps`, la ligne d'état, la zone de réponse et un bouton d'envoi. L'écran tient dans la fenêtre au-dessus de 1100px, note de la coque comprise (la route porte `data: { fitsWindow: true }`) : la conversation défile à l'intérieur, s'ouvre sur ses dernières répliques et garde sa zone de réponse visible. En une colonne, la page descend jusqu'au pied de la conversation à l'ouverture. La demande d'accord est dite aux lecteurs d'écran (`AnnoncesStore.annoncer`). Quand Akari veut créer une étape ou un pas, il le demande dans la conversation (« Akari propose d'ajouter l'étape « Portfolio ». On l'ajoute ? » : « Ajouter » / « Pas maintenant »). À droite, l'arête de l'objectif se remplit au fil des ajouts. On y arrive depuis le nouvel objectif et depuis « Proposer des pas avec Akari » sur une étape (la requête `?etape=<id>` prépare la demande).
- Le rendu Markdown assaini, le chargement de l'historique, la reprise du workflow et l'interrogation toutes les secondes restent tels quels.
- **Ce que le compte ne permet pas** (17 décembre 2026) : quand le quota d'Akari est atteint, ou qu'aucune règle n'ouvre Akari au compte, Akari le dit lui-même dans le fil, dans une réplique sans bouton : « Ton compte me permet 3 réponses, et je te les ai données. », suivie du moment du retour quand il y en a un (« Je te retrouve demain à 1 h. », à l'heure de la personne). Ce n'est pas une panne : la note de la coque ne s'en mêle pas, la phrase est annoncée aux lecteurs d'écran, et l'invitation à proposer des étapes se retire tant que la réplique est là. La zone de réponse reste ouverte : le serveur est seul juge du prochain envoi.
- **Un message refusé revient dans la zone de réponse** (quota, tour déjà en cours, message trop long, trop de messages à la suite, message qui n'est pas parvenu), devant ce que la personne a écrit depuis.
- **Un tour joué ailleurs** (un autre onglet, un autre appareil) arrive dans la conversation ouverte : Apex suit le flux de l'assistant tant que l'écran est affiché et l'onglet visible. Le détail est dans `docs/features/integration-apex-brain.md`.

## 6. La voix

Empreinte tutoie, en phrases courtes. Jamais : « échec », « erreur », « raté », « en retard », « supprimer », de pourcentage, de point d'exclamation, d'emoji. Les erreurs s'écrivent en `encre`, avec la solution : « Je n'ai pas pu enregistrer ce pas. Vérifie ta connexion, puis réessaie. » La progression se lit par ce qui est fait : `legendeProgression`, `formaterAttente`, `formaterSerie` de `@empreinte-studio/angular`. Le test de voix transverse (`apps/apex-client/src/app/voice.spec.ts`) passe tous les textes de `src/app` (gabarits, attributs lisibles, chaînes des composants, titres des routes) dans `motsAEviter()` d'Empreinte et dans `voiceIssues()` d'Apex, qui voit aussi les mots accentués, « erreur » et les emoji.

## 7. Ce qui remplace les toasts

`AnnoncesStore` (`apps/apex-client/src/chore/stores/annonces.store.ts`, fourni à la racine) :

- `annoncer(texte)` : une réussite, dite aux lecteurs d'écran par le `LiveAnnouncer` du CDK, sans rien afficher. Rien ne surgit.
- `signaler(texte)` : quelque chose n'a pas marché ; la coque l'affiche dans la page, dans un `aside[eNote]` signé Akari, avec un bouton « Compris », et l'annonce aussi.

## 8. Le thème

`provideEmpreinte({ theme: 'jour' })` dans `app.config.ts` ; le script d'`index.html` applique le thème retenu avant le démarrage, comme la vitrine. Les réglages de la coque proposent Jour, Nuit et « Comme l'appareil », puis, après un séparateur, « Me déconnecter ».

## 9. L'ordre du travail

1. **Fondations** : le catalogue des composants, la couche de mise en page (`libs/design-tokens`), le contrôle `tools/design-system/check.mjs` réécrit pour Empreinte, la plomberie (`provideEmpreinte`, thème, `AnnoncesStore`, modèles de vue), les skills et `CLAUDE.md`.
2. **Écrans**, en parallèle : coque et routes, Objectifs, Nouvel objectif, Arête et ses feuilles, Akari, Matrice, Connexion.
3. **Intégration** : départ de PrimeNG, lint, typecheck, tests, build, revue contradictoire écran par écran, vérification dans le navigateur.

## 10. La liste de vérification d'un écran

- [ ] Un seul sceau (bouton `sceau`, grand sceau ou tête d'arête).
- [ ] Une corne par groupe, toujours avec `aria-current`, jamais en décoration.
- [ ] Les lumières en petites touches, jamais pour un état.
- [ ] Aucune erreur en rouge, aucun pourcentage, aucun point d'exclamation, aucun « en retard ».
- [ ] Cibles de 44px (36px en petit) ; focus visible ; Jour et Nuit vérifiés ; lisible à 375px.
- [ ] Plus de `p-*`, `pButton`, `pi pi-*`, `::ng-deep`, `[dt]`.
- [ ] `npx nx lint apex-client`, `npx nx typecheck apex-client`, `npx nx vite:test apex-client` et `npx nx build apex-client` passent.

## 11. Suivi

Ce que la migration laisse ouvert. Rien de ceci n'est compensé ni simulé côté client : chaque point attend une décision, un cas d'usage ou une version d'Empreinte. La même liste, en bref, est dans `TODO.md`.

### Back-end : passé à Apex Brain (29 octobre 2026)

Le client n'a plus ni domaine ni infrastructure : il appelle l'API d'Apex Brain (dépôt `tiffan-source/apex-brain`, `docs/api.md`), qui a repris les points ouverts ici.

- **`findObjectiveWithASpecificTaskId`** : corrigé dans le serveur (les pas relus gardent `done`, leur description et leur échéance) ; modifier ou déplacer un pas ne remet plus ses voisins à « non faits ».
- **Le tri du chargement** : `GET /v1/objectives` trie par création, puis par id, pour que l'affichage ne saute pas. Ce n'est pas un ordre : étapes et pas sont indépendants.
- **Fait ou non fait** : `GET /v1/objectives` rendait `done` pour chaque objectif et chaque étape (au moins un pas, et tous faits) : la règle a quitté le client. En v2, la colonne n'est pas encore tenue à jour (ADR 0006 d'apex-brain).
- **La v2 de l'API** (7 novembre 2026) : le client n'appelle plus que `/v2`. Une lecture BFF, `GET /v2/bff/objective-tree` (l'arbre, que le mapper aplatit), et des commandes nommées qui rendent l'objectif ou le pas créé ou changé ; ce qu'elles rendent remplace l'élément, sans relecture. Un geste qui touche plusieurs champs donne plusieurs commandes, chacune acceptée ou revenue en arrière seule. Un 404 sur une commande retire l'élément de l'écran.
- **Les codes d'erreur** : chaque refus de l'API porte un code stable ; `SessionStore` garde ce code et `translateAuthError` choisit sa phrase d'après lui, sans plus lire les messages anglais de Supabase.
- **Le workflow d'Akari** tourne dans le serveur : une panne ramène le tour au repos avec `lastError` (plus de « Akari réfléchit… » sans fin), sans inspecteur Stately.
- **Les longueurs** : l'API borne un nom à 200 caractères, une description ou un pourquoi à 5 000 (`TEXT_MAX_LENGTH`, `api.models.ts`), un message à Akari à 4 000. Les formulaires s'arrêtent avant (`limitText`, `sheet-validation.ts` ; `[formField]` pose `maxlength`), et e-champ dit « C'est un peu long : … caractères au plus. » pour un texte écrit avant cette limite. La zone de réponse d'Akari ne borne pas encore son message : l'API le refuse, la note le dit, et le message revient dans la zone de réponse.
- **Effacer** (7 novembre 2026) : `DELETE /v1/objectives/{id}` (un objectif ou une étape, avec tout ce qui en dépend) et `DELETE /v1/tasks/{id}` ont leur geste, en trois poids, comme dans la maquette « Effacer » : un pas part tout de suite par son × et sa trace le laisse revenir (« Remettre » ; une trace à la fois : un autre pas effacé fait partir pour de bon celui qui attendait) ; une étape part après une validation sur place, au pied de l'étape ouverte, qui dit ce qu'elle emporte (l'arête la montre en pointillés, « Sort du plan ») ; l'objectif part depuis le pied de la feuille « Modifier l'objectif », quand on a réécrit son nom, puis l'écran revient à la liste. Les composants viennent d'Empreinte 0.6.0, les mots propres à Apex de `app/objective/erase-labels.ts`. Le store (`withDeleteTask`, `withDeleteObjective`) retire tout de suite ce qui part, le remet à sa place si l'API ne l'efface pas (et relit les objectifs si l'issue est inconnue : l'API dit ce qui est vrai), et tient un élément déjà effacé (404) pour effacé. Un pas qui n'est pas encore enregistré n'a pas de × ; effacer une étape ou l'objectif fait d'abord partir le pas dont la trace attendait. La feuille de confirmation ne propose pas « Laisser filer » : ce cas d'usage manque encore (§ 3).
- **La déconnexion et le retrait d'une échéance** ont leur geste (17 décembre 2026). « Me déconnecter » est la dernière entrée du menu « Réglages », après un séparateur : `POST /v2/auth/logout` ferme la session du serveur, puis celle du navigateur se ferme, même si le serveur n'a pas répondu, et la personne retourne à la connexion. Dans les feuilles « Modifier l'objectif » et « Modifier l'étape », « Pour quand » est facultatif : vider le champ retire l'horizon (`removeObjectiveDeadline`), et l'aide du champ le dit quand il y en a un. Une date laissée incomplète n'est pas un champ vidé : la feuille la signale et n'enregistre rien.
- **Encore sans cas d'usage** : laisser filer (objectif, étape, pas), la pause et la reprise, les domaines de vie, les échéances des pas, les empreintes et les paliers (§ 3).
- **Plus aucune règle métier dans le client** (2 novembre 2026) : fait ou non fait vient de l'API (`done`) ; le quadrant d'un pas est retiré du client. Il attend le champ d'Apex Brain (§ 4 ; `docs/technical/data-flow.md`, « What the client does not compute ») : d'ici là, la matrice est retirée de la navigation. Le déplacement d'un pas vers un quadrant, lui, ne revient pas (§ 4).

### Apex Brain : rôles, quota d'Akari et flux de l'assistant (17 décembre 2026)

Le client suit trois services qu'Apex Brain a ajoutés depuis le portage (`docs/features/integration-apex-brain.md`) :

- **Les rôles** du compte (`standard`, `premium`, `admin`) arrivent avec la session. La coque écrit le type du compte sous le nom de la personne, en `repere` à l'encre douce, sur une ligne à lui (`.account`, `shell.css` : la colonne du nom, 68px, le couperait) : « Compte premium » (le rôle le plus étendu). Aucun écran ne s'ouvre ni ne se ferme d'après un rôle.
- **Le quota d'Akari** : le refus du serveur est dit par Akari dans le fil (§ 5). Le client ne compte rien.
- **Le flux de l'assistant** annonce la réponse d'Akari ; l'interrogation toutes les secondes reste pendant un tour, pour ce que le flux ne porte pas (ce que fait Akari, une demande d'accord, une panne).
- **Contrôle dans le navigateur** fait le 17 décembre 2026 contre Apex Brain lancé en local, en Jour, en Nuit, à 1440 et à 375px : ce qui a été joué, les trois défauts corrigés, celui d'`e-menu` laissé à Empreinte et ce qui n'a pas été vérifié sont dans `docs/features/integration-apex-brain.md`, § 7.

### Empreinte, en amont (à proposer dans le dépôt `empreinte-studio/empreinte`)

- **Voix** : `motsAEviter` voit les mots accentués depuis la 0.6.0 (« échec », « raté », « manqué », « supprimé ») mais ne connaît ni « erreur » ni les emoji (Apex complète avec `voiceIssues`) ; `formaterAttente` ne sait pas dire une date future (elle donne « Pour aujourd'hui »).
- **Akari** : réglé en 0.3.0. Les répliques sont des `li[eReplique]` (dans `e-conversation` ou un `ol[eFil]`), plus des `aside[eNote]` : plus de régions « complementary » en double, et la seule note de l'écran est celle de la coque.
- **Navigation** : `ELienNav` ne pose la corne que pour `aria-current="page"` (pas pour `"true"`, la section courante) ; `e-menu` ne marque pas l'entrée choisie (ni `menuitemradio` ni `aria-checked` : Apex écrit « · choisi »). `e-menu` choisit aussi sa position avant de rendre ses entrées : près du bas de la fenêtre, il se déplie sous elle. Sur ordinateur, le menu « Réglages » du bas de la navigation s'ouvre ainsi hors de l'écran, et ses entrées (les thèmes, « Me déconnecter ») ne s'atteignent qu'au clavier ; sous 760px, celui du bandeau s'ouvre dans la fenêtre (mesuré le 17 décembre 2026 ; c'était déjà vrai pour le choix du thème).
- **`e-matrice`** (pour le retour de la matrice, § 3) : sous 640px, les axes restent au-dessus d'une grille passée sur une colonne et deviennent faux ; le compte d'un quadrant n'est pas personnalisable et ses titres sont figés en `h3`.
- **`e-arete`** : pas de variante brouillon (la tête est toujours un sceau), noms tronqués (18 / 22 / 2 × 15 caractères), pas d'identifiant dans `choisir` pour l'arête repliée « Faites », l'étape choisie n'est pas marquée, bornes carrées au lieu d'empreintes.
- **`e-filtres`** (le filtre par objectif de la matrice, § 3) : pas de nom accessible par option (`OptionFiltre` n'a que `valeur`, `libelle`, `lumiere`) ; le libellé, coupé pour tenir sur un téléphone, est le seul nom du bouton. Apex gardait des libellés différents (`distinctShortTitles`, « Préparer le… 2027 », parti avec la matrice : à reprendre dans l'historique Git) ; un `libelleComplet` (ou `aria-label`) par option rendrait le titre entier aux lecteurs d'écran.
- **Contenu** : la prose du Markdown rendu est réglée en 0.3.0, dans les répliques (`.ds-prose` a quitté Apex).

### Client, à reprendre

- Contrôle dans le navigateur fait le 21 octobre 2026 sur le Supabase local, avec un compte de test : connexion et inscription, Objectifs, Nouvel objectif jusqu'à « Je m'y engage », l'arête (ajout d'étape et de pas par les feuilles, case cochée), la matrice (« Déplacer vers… »), le thème Nuit retenu, captures à 1440 et 375px en Jour et en Nuit, sans erreur de console ni débordement horizontal. Trois défauts trouvés et corrigés : la zone du `LiveAnnouncer` s'affichait en bas de page (le CDK ne charge pas `.cdk-visually-hidden` pour lui : `chore/providers/a11y.provider.ts` lui donne une zone `e-masque`), les répliques étaient signées de l'adresse e-mail (`firstName`), l'arête d'Akari défilait jusqu'à sa fin et coupait le nom des étapes. Non vérifié : une vraie réponse d'Akari (voir ci-dessous).
- **Tester Akari en local** : lancer Apex Brain (`npx nx serve api` dans son dépôt) avec sa clé Gemini ; sans elle, le tour s'arrête et la coque le signale (« Je n'ai pas pu terminer ma réponse. Réessaie dans un instant. »).
- Chaque geste d'`ObjectiveStore` a son issue, que `OptimisticWrites` rend au store (jamais à l'écran) ; `requestStatus` ne dit que le chargement. Le store mène la suite de « Je m'y engage » (`creatingObjective()`, puis Akari s'ouvre si la personne attend encore).
- Aucun geste ne vise un élément pas encore enregistré (ADR 0002) : il est visible, inactif, et dit « J'enregistre… ». Avec l'instance gratuite de Render endormie, cette attente peut durer une minute.
- `ChatStore` relit l'état du workflow tant que la panne est passagère : au bout de quelques secondes, la note de la coque dit qu'Akari réessaie, et s'en va dès que le serveur répond. Si l'API refuse de rendre l'état (objectif introuvable…), la zone de réponse reste désactivée et seule la note l'explique. Un message refusé (trop long…) revient dans la zone de réponse (§ 5).
- La note de signalement est en haut du contenu : après défilement, seuls les lecteurs d'écran l'entendent tout de suite.
- Le brouillon du nouvel objectif pose `[eSurface]` dans `.ds-panels` : son filet se double de celui de la trame (`.cards`, dans `objectives.css`, ne vaut que pour une trame faite de surfaces ; à régler dans une feuille du nouvel objectif).
- `apps/apex-client/src/styles/layout.css` garde 18 utilitaires `.ds-*` qu'aucun écran n'utilise (écarts, alignements, `.ds-grid-auto`, `.ds-cols-3`, `.ds-span-*`, `.ds-text-*`) : à garder ou à retirer.

