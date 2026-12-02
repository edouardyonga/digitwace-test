# Mini-système de paiement

Application de démonstration pour un test technique fullstack : gestion d’utilisateurs avec solde et paiements, avec les garanties attendues pour des opérations financières (idempotence, concurrence, atomicité, précision monétaire).

## Fonctionnalités

- Créer / initialiser un utilisateur avec un solde
- Effectuer un paiement à partir du solde disponible
- Consulter un paiement par sa référence
- Consulter l’historique des paiements d’un utilisateur
- Consulter le solde disponible

## Technologies

| Couche | Choix |
| --- | --- |
| Environnement | Node.js 20+ |
| Langage | TypeScript |
| API | Fastify |
| Stockage | SQLite (`sql.js` WebAssembly) |
| Tests | Vitest |
| Interface | Console de suivi (HTML/CSS + TypeScript → `public/app.js` via esbuild) |

## Installation

```bash
npm install
```

## Exécution

```bash
npm start
```

(`npm start` / `npm run dev` compilent d’abord le front TypeScript avec `build:ui`.)

- API + interface : [http://localhost:3000](http://localhost:3000)
- Base SQLite fichier : `data/app.db`
- Variables optionnelles : `PORT`, `HOST`, `DB_PATH`

Mode développement (rechargement) :

```bash
npm run build:ui   # ou npm run dev:ui (mode observation)
npm run dev
```

## Déploiement (Fly.io)

Un `Dockerfile` et un `fly.toml` sont prêts avec persistance SQLite sur un volume monté (`/data/app.db`) et sonde `/health` :

```bash
fly launch --no-deploy          # ou fly apps create <nom-app> (adapter app dans fly.toml)
fly volumes create digitwace_data --region cdg --size 1
fly deploy --ha=false           # 1 seule Machine pour SQLite + mutex en mémoire
```

## Tests automatisés

Les scénarios A à E du sujet (plus la validation des montants) :

```bash
npm test
```

| Scénario | Ce qui est vérifié |
| --- | --- |
| A — Paiement normal | Débit 30 000 sur 100 000 → solde 70 000, statut `COMPLETED` |
| B — Solde insuffisant | Tentative 35 000 sur 20 000 → `REJECTED`, solde inchangé |
| C — Demande répétée | Même `idempotencyKey` → un seul débit, même référence |
| D — Demandes simultanées | 80 000 et 50 000 en parallèle sur 100 000 → un seul succès, solde cohérent |
| E — Erreur technique | `simulateFailure: true` → rollback, statut `FAILED`, solde intact |

## API

### Créer un utilisateur

```bash
curl -s -X POST http://localhost:3000/users \
  -H 'Content-Type: application/json' \
  -d '{"name":"Alice","initialBalance":100000}'
```

### Consulter le solde

```bash
curl -s http://localhost:3000/users/<USER_ID>/balance
```

### Effectuer un paiement

```bash
curl -s -X POST http://localhost:3000/payments \
  -H 'Content-Type: application/json' \
  -d '{"userId":"<USER_ID>","amount":30000,"idempotencyKey":"order-1"}'
```

Pour simuler l’erreur technique (scénario E) :

```bash
curl -s -X POST http://localhost:3000/payments \
  -H 'Content-Type: application/json' \
  -d '{"userId":"<USER_ID>","amount":30000,"idempotencyKey":"order-err","simulateFailure":true}'
```

### Consulter un paiement

```bash
curl -s http://localhost:3000/payments/<REFERENCE>
```

### Historique

```bash
curl -s http://localhost:3000/users/<USER_ID>/payments
```

## Interface utilisateur

Console **DIGITWACE** (accueil → solde principal + journal + panneau « Payer »).

Source front : [`src/frontend/app.ts`](src/frontend/app.ts) → bundle [`public/app.js`](public/app.js).

Ouvrir [http://localhost:3000](http://localhost:3000) pour :

1. Ouvrir un compte (solde initial)
2. Lire le solde et le journal
3. Payer (clé d’idempotence + option erreur technique)
4. Retrouver une référence (surbrillance dans le journal)

## Fonctionnement général & choix techniques

> Documentation détaillée dédiée disponible dans [`DOCUMENTATION.md`](DOCUMENTATION.md).

### Modèle

- **Utilisateur** : identifiant UUID, nom, solde entier.
- **Paiement** : référence unique (`PAY-…`), montant, statut, clé d’idempotence unique **par utilisateur**.

### Statuts

| Statut | Signification |
| --- | --- |
| `PENDING` | Pris en charge, pas encore finalisé |
| `COMPLETED` | Débit effectué avec succès |
| `REJECTED` | Refus métier (solde insuffisant) — **aucun débit** |
| `FAILED` | Erreur technique — transaction annulée, **aucun débit** |

Un refus d’insuffisance de fonds renvoie HTTP **200** avec `status: "REJECTED"` : le paiement reste consultable par référence et une rejoue idempotente renvoie le même résultat.

### Précision monétaire

Les montants sont des **entiers FCFA** (pas de subdivision). Aucun calcul en flottant : validation via `Number.isInteger` / parse strict. Contraintes SQL `amount > 0` et `balance >= 0`.

### Idempotence (scénario C)

Chaque demande porte une `idempotencyKey`. Si la même clé est renvoyée pour le même utilisateur (même si d’autres paramètres diffèrent), le système considère qu’il s’agit de la **même transaction**, retourne le paiement existant sans nouveau débit avec `idempotentReplay: true` (signalé dans l’interface). Contrainte SQL `UNIQUE (user_id, idempotency_key)`.

### Concurrence & cohérence (scénarios D / E)

1. **Mutex asynchrone par utilisateur** (`async-mutex`) : sérialise les gestionnaires Node pour un même compte.
2. **`BEGIN IMMEDIATE`** SQLite : verrou d’écriture dès le début de la transaction (lecture du solde + éventuel débit atomiques).
3. **Débit + enregistrement du paiement** dans la **même transaction**. En cas d’exception (`simulateFailure` ou autre), `ROLLBACK` : le solde ne bouge pas ; un enregistrement `FAILED` peut être posé ensuite **sans** débit.

### Évolutions possibles

- Journal comptable en ajout seul (grand livre) en plus du solde courant
- Authentification / multi-tenant
- File de messages et exécuteurs dédiés pour un traitement asynchrone à grande échelle
- PostgreSQL + `SELECT … FOR UPDATE` en environnement multi-instances
