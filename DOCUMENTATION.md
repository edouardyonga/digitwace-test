# Documentation technique — Mini-système de paiement Digitwace

Ce document présente le fonctionnement général de l’application et les principaux choix d’architecture et de conception retenus pour répondre aux exigences de fiabilité financière du test.

---

## 1. Fonctionnement général

L’application est une API REST Fastify servie avec une interface web statique (« console de suivi ») et adossée à une base SQLite locale (`data/app.db` en exécution, `:memory:` dans les tests).

### Architecture en couches

| Couche | Fichier(s) | Rôle |
| --- | --- | --- |
| Entrée HTTP & serveur | [`src/server.ts`](src/server.ts), [`src/app.ts`](src/app.ts) | Démarre Fastify, sert `public/`, expose les routes REST et traduit les erreurs métier (`ValidationError` → `400`, `NotFoundError` → `404`). |
| Domaine monétaire | [`src/money.ts`](src/money.ts) | Parse et valide strictement les montants en **entiers FCFA** sûrs (`Number.isInteger`, `Number.isSafeInteger`). |
| Services métier | [`src/services/user.service.ts`](src/services/user.service.ts), [`src/services/payment.service.ts`](src/services/payment.service.ts) | Gestion des comptes utilisateurs, verrouillage par utilisateur, idempotence et orchestration transactionnelle des paiements. |
| Persistance | [`src/db.ts`](src/db.ts) | Initialise SQLite via `sql.js` (WASM, `foreign_keys = ON`) et crée le schéma `users` / `payments` avec contraintes d’intégrité. |
| Interface utilisateur | [`src/frontend/app.ts`](src/frontend/app.ts), [`public/index.html`](public/index.html), [`public/styles.css`](public/styles.css) | Client TypeScript compilé vers [`public/app.js`](public/app.js) via `esbuild` (accueil, solde, paiement, rejoue idempotente, journal et recherche par référence). |

### Cycle de vie d’un paiement (`POST /payments`)

```text
Requête POST /payments
  │
  ├─► 1. Validation des entrées (userId, idempotencyKey non vide, amount entier > 0)
  │
  ├─► 2. Acquisition du Mutex par utilisateur (async-mutex)
  │
  ├─► 3. Vérification idempotence (user_id, idempotency_key)
  │        └─ si déjà présent → retour immédiat du paiement existant (idempotentReplay: true), aucun débit
  │
  └─► 4. Transaction SQLite BEGIN IMMEDIATE
           ├─ Re-vérification idempotence sous verrou d’écriture
           ├─ Lecture du solde utilisateur
           ├─ Si solde < amount → INSERT status='REJECTED' → COMMIT (idempotentReplay: false)
           └─ Si solde >= amount :
                ├─ INSERT status='PENDING'
                ├─ UPDATE users SET balance = balance - amount WHERE id = ? AND balance >= ?
                ├─ Si erreur technique (ex. simulateFailure) :
                │     ROLLBACK (solde restauré) → INSERT status='FAILED' hors débit
                └─ Sinon :
                      UPDATE status='COMPLETED' → COMMIT (idempotentReplay: false)
```

---

## 2. Choix techniques et justifications

### 1. Entiers FCFA sans calcul flottant
- **Choix** : les montants et soldes sont stockés en `INTEGER` dans SQLite et validés côté TypeScript via `parseAmount` ([`src/money.ts`](src/money.ts)).
- **Pourquoi** : le franc CFA n’a pas de centimes ; manipuler uniquement des entiers sûrs élimine les erreurs d’arrondi IEEE-754 (`0.1 + 0.2`) et rejette explicitement les montants décimaux (`10.5`), nuls ou négatifs (`HTTP 400`).

### 2. SQLite (`sql.js` WebAssembly) + `BEGIN IMMEDIATE`
- **Choix** : base SQLite embarquée via `sql.js` (WebAssembly, sans binaire natif C++), avec `PRAGMA foreign_keys = ON`, transactions `BEGIN IMMEDIATE` et persistance fichier (`data/app.db` en local, `/tmp/app.db` éphémère sur Vercel).
- **Pourquoi** : zéro dépendance native ou configuration externe (compatible exécution locale et démo serverless Vercel) tout en conservant les garanties ACID SQLite et l’ordre strict des écritures.

### 3. Mutex asynchrone par utilisateur (`async-mutex`)
- **Choix** : une file d’attente par `userId` (`Map<string, Mutex>`) dans `PaymentService`.
- **Pourquoi** : dans Node.js, deux requêtes HTTP simultanées pour le même compte (scénario D) peuvent exécuter du code asynchrone en parallèle avant l’accès SQLite. Le mutex sérialise les opérations d’un même utilisateur sans bloquer les autres utilisateurs.

### 4. Contraintes d’intégrité directement en base
- **Choix** :
  - `CHECK (balance >= 0)` sur `users` et `CHECK (amount > 0)` sur `payments`
  - `UNIQUE` sur `payments.reference` (`PAY-<16 hex>`)
  - `UNIQUE (user_id, idempotency_key)` sur `payments`
- **Pourquoi** : la base reste l’ultime garde-fou contre un solde négatif, une collision de référence ou un double débit, même en cas de bug applicatif ou de concurrence.

### 5. Idempotence stricte par `(userId, idempotencyKey)`
- **Choix** : toute réutilisation d’une `idempotencyKey` pour un utilisateur donné est traitée comme la même demande et renvoie l’enregistrement initial avec `idempotentReplay: true`, sans nouveau débit.
- **Pourquoi** : garantit la sûreté des relances réseau (scénario C). Ce comportement est transparent grâce au drapeau `idempotentReplay` retourné par l’API et signalé dans l’interface.

### 6. Statuts explicites (`PENDING`, `COMPLETED`, `REJECTED`, `FAILED`) et HTTP 200 sur `REJECTED` / `FAILED`
- **Choix** : un refus métier (`REJECTED`, solde insuffisant) et une erreur technique simulée (`FAILED`) retournent HTTP `200` avec l’objet paiement persisté (et `400`/`404` pour les requêtes invalides ou ressources inconnues).
- **Pourquoi** : le client obtient immédiatement une `reference` consultable via `GET /payments/:reference` et traçable dans l’historique, tout en conservant le même contrat en cas de rejoue idempotente. Pour un `FAILED`, la transaction de débit est annulée par `ROLLBACK` avant d’enregistrer l’échec.

### 7. Interface TypeScript légère compilée par `esbuild`
- **Choix** : pas de framework front lourd ; un client TypeScript typé ([`src/frontend/app.ts`](src/frontend/app.ts)) compilé en un bundle statique ([`public/app.js`](public/app.js)) servi directement par Fastify.
- **Pourquoi** : démarrage immédiat via `npm start` sans serveur front séparé, tout en gardant la sûreté de typage entre les DTO API et l’interface.

---

## 3. Limites assumées et pistes d’évolution

- **Journal comptable en ajout seul (grand livre)** : le solde courant est mis à jour sur `users` ; en production, chaque mouvement alimenterait un grand livre immuable (écritures débit/crédit).
- **Mono-instance** : le mutex en mémoire couvre la concurrence au sein d’un processus Node ; en multi-instances, on passerait sur PostgreSQL avec `SELECT … FOR UPDATE` (ou verrou distribué).
- **Traitement asynchrone** : dans cette implémentation synchrone, `PENDING` transite vers `COMPLETED` dans la même transaction ; un passage à l’échelle utiliserait une file de messages et des exécuteurs dédiés.
