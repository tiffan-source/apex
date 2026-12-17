DATA FLOW
=========

During its lifecycle, data exists in four different representations: the domain and persistence layers, which live in the server (Apex Brain), the HTTP contract the server and its clients exchange, and the client layer.

Domain Layer
------------

The domain layer contains the business logic of the application. It is mainly composed of use cases and entities.

A use case should not exist because a client needs an action for a specific screen. It should exist because it represents a meaningful capability of the application.

The domain layer should describe useful actions and processes that help users achieve their goals, independently of any user interface.

For example:

-   `GetAllObjectives` only exposes stored data.
-   `GetImportantObjectivesForToday` represents a business intention because it applies rules to determine which objectives need attention.

This is where data is in its **awake / working** state.


Persistence Layer
-----------------

The persistence layer is responsible for storing and retrieving data.

Repositories are the bridge between the domain and the storage. The domain should not know how data is stored or retrieved.

The persistence layer contains data in its **sleep** state.


Client Layer
------------

The client layer is responsible for presenting domain capabilities to the user.

It is a separate application built on top of the domain layer. It has its own constraints, such as performance, user experience, and rendering.

The client does not directly use domain data. It uses a representation adapted for the user interface: the **View Model**.

The client layer contains data in its **ready to be displayed** state.


Data Representation
-------------------

Example: defining a new objective.

```mermaid
flowchart LR

A[User Action]
B[Objective Model<br/>Domain]
C[Objective Data<br/>Persistence]
E[Objective Output<br/>HTTP contract]
D[Objective ViewModel<br/>Client]

A --> E
E --> B
B --> C
B --> E
E --> D
```

The domain and persistence layers live in the server. Between the server and the clients, data travels in a fourth shape: the **HTTP contract** (the request and response schemas of the API, documented in `docs/api.md` of apex-brain). The clients build their View Models from it.


Applications
------------

There are currently three software systems:

-   `apex-brain` (repository `tiffan-source/apex-brain`): the server. It holds the domain and persistence layers — the core business logic, Supabase, Gemini, Firebase and Akari's workflow — and exposes the capabilities over a REST API.
-   `apex-client` (this repository): the web application used by the person.
-   the mobile application (React Native, Expo).

The clients are complete applications with their own architecture and data flow. They only consume the capabilities exposed by the API. In the web client:

-   `apps/apex-client/src/chore/api/` calls the API: `api.models.ts` describes the HTTP contract, one service per context (`ObjectivesApi`, `AssistantApi`, `AuthApi`) calls its routes, and every failure becomes an `ApiError` carrying the API's error code; `ApiEventStream` (`event-stream.ts`) follows the API's event streams, today the assistant's, which announces Akari's reply;
-   the stores (`chore/stores/`) send the person's gestures through these services, optimistically: one module, `OptimisticWrites` (`chore/stores/utils/optimistic-writes.ts`), runs every gesture's cycle (show it, queue its commands, accept or roll back each one, re-read once when an outcome is unknown), and no gesture targets an element the API has not saved yet (ADR 0002);
-   the mappers (`chore/mapper/`) turn the HTTP contract into View Models.


What the client does not compute
--------------------------------

The web client holds no business rule. It does not decide whether a stage is done, whether an objective is « accomplished », nor in which Eisenhower quadrant a step falls. These are Apex Brain's rules (the decisions are written in `docs/features/migration-empreinte.md`, § 4), shared with the mobile application.

Whether a stage or an objective is done, the API says so (`done` in the tree of `GET /v2/bff/objective-tree`, or in the entity a command returns), the client displays it and counts it, and never deduces it from the steps. It does not read the tree again after an accepted gesture (`docs/adr/0001-pas-de-relecture-apres-un-geste-accepte.md`): the entity a command returns replaces the element. The tree is re-read only at load, when a command's outcome is unknown (no answer, 5xx), and after Akari writes (in this page, or in a turn played elsewhere that the assistant's event stream announced); that re-read keeps trying while the failure is transient: the shell's note comes with the fourth retry and goes as soon as the server answers. For now the v2 keeps a stage's and an objective's `done` at `false`: none shows as done until Apex Brain keeps that column up to date and returns it after a command on a step. The words « étape accomplie » follow `done` too, never the count of steps. Stages and steps have no order: they are independent, the client numbers none and picks none.

The API does not return the quadrant of a step yet, so the screens do not show it (removed from the client on 2 November 2026): the matrix screen is withdrawn (`/matrice`, `/matrix` and `/focus` lead home). When it returns, a step does not move from it: it changes quadrant when its importance or urgency is edited on its objective.

To bring it back, the API returns it first — a field of the tree (`GET /v2/bff/objective-tree`) and of the step a command returns — then the client maps and displays it. Never compute it in the client.

Nor does the client decide what an account may do. The account's roles (`standard`, `premium`, `admin`) come with the session and are displayed (the shell writes « Compte premium » under the person's name); they never open or close a screen: the server refuses what a role does not allow (403 `FORBIDDEN`). Akari's quota is a server rule too — a number of answered messages per role, over all time, a day or a month, that can change at any time without a deployment. The client does not count messages and does not know what is left (no route says it): it learns the limit from the refusal (403 `AKARI_QUOTA_EXCEEDED`, with the limit, the window and the moment it resets) and lets Akari say it in the thread, with that moment written in the person's time zone. The composer stays open: only the server judges the next send. The details are in `docs/features/integration-apex-brain.md`.

What stays in the client is presentation and form values, not rules: the names of the five importance and urgency levels (`IMPORTANCE_OPTIONS`, `URGENCY_OPTIONS`) and the levels pre-selected in the « Ajouter un pas » sheet (`NEW_TASK_LEVELS`, which the person changes), all in `chore/constants/task.constante.ts`. The client sends the levels; which quadrant they put a step in is the API's answer.
