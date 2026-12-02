import { randomUUID } from "node:crypto";
import { Mutex } from "async-mutex";
import type { Db } from "../db.js";
import { assertPositiveAmount, MoneyError, parseAmount } from "../money.js";
import type {
  CreatePaymentInput,
  Payment,
  PaymentCreateResult,
  PaymentStatus,
} from "../types.js";
import { NotFoundError, ValidationError } from "./user.service.js";

interface PaymentRow {
  id: string;
  reference: string;
  user_id: string;
  amount: number;
  status: PaymentStatus;
  idempotency_key: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface UserBalanceRow {
  id: string;
  balance: number;
}

function mapPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    reference: row.reference,
    userId: row.user_id,
    amount: row.amount,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PaymentService {
  private readonly userLocks = new Map<string, Mutex>();

  /**
   * Hook optionnel invoqué sous le verrou par utilisateur, avant écriture.
   * Utilisé dans les tests de concurrence pour forcer le chevauchement des requêtes.
   */
  onBeforeProcess: (() => Promise<void>) | null = null;

  constructor(private readonly db: Db) {}

  private lockFor(userId: string): Mutex {
    let mutex = this.userLocks.get(userId);
    if (!mutex) {
      mutex = new Mutex();
      this.userLocks.set(userId, mutex);
    }
    return mutex;
  }

  private findByIdempotency(
    userId: string,
    idempotencyKey: string,
  ): Payment | null {
    const row = this.db
      .prepare(
        `SELECT id, reference, user_id, amount, status, idempotency_key,
                error_message, created_at, updated_at
         FROM payments
         WHERE user_id = ? AND idempotency_key = ?`,
      )
      .get(userId, idempotencyKey) as PaymentRow | undefined;

    return row ? mapPayment(row) : null;
  }

  getByReference(reference: string): Payment {
    const row = this.db
      .prepare(
        `SELECT id, reference, user_id, amount, status, idempotency_key,
                error_message, created_at, updated_at
         FROM payments
         WHERE reference = ?`,
      )
      .get(reference) as PaymentRow | undefined;

    if (!row) {
      throw new NotFoundError(`Paiement introuvable : ${reference}`);
    }
    return mapPayment(row);
  }

  listByUser(userId: string): Payment[] {
    const user = this.db
      .prepare(`SELECT id FROM users WHERE id = ?`)
      .get(userId) as { id: string } | undefined;

    if (!user) {
      throw new NotFoundError(`Utilisateur introuvable : ${userId}`);
    }

    const rows = this.db
      .prepare(
        `SELECT id, reference, user_id, amount, status, idempotency_key,
                error_message, created_at, updated_at
         FROM payments
         WHERE user_id = ?
         ORDER BY created_at DESC`,
      )
      .all(userId) as PaymentRow[];

    return rows.map(mapPayment);
  }

  /**
   * Traite un paiement avec :
   * - mutex asynchrone par utilisateur (sérialise les requêtes Node concurrentes)
   * - SQLite BEGIN IMMEDIATE (verrou d'écriture pour les processus concurrents)
   * - clé d'idempotence (aucun double débit lors des relances)
   * - débit et insertion du paiement atomiques
   */
  async create(input: CreatePaymentInput): Promise<PaymentCreateResult> {
    if (!input.userId || typeof input.userId !== "string") {
      throw new ValidationError("L'identifiant utilisateur (userId) est obligatoire");
    }

    const idempotencyKey =
      typeof input.idempotencyKey === "string"
        ? input.idempotencyKey.trim()
        : "";
    if (!idempotencyKey) {
      throw new ValidationError("La clé d'idempotence (idempotencyKey) est obligatoire");
    }

    let amount: number;
    try {
      amount = parseAmount(input.amount, "amount");
      assertPositiveAmount(amount, "amount");
    } catch (err) {
      if (err instanceof MoneyError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }

    const simulateFailure = Boolean(input.simulateFailure);

    return this.lockFor(input.userId).runExclusive(async () => {
      // Chemin rapide : rejeu sans ouvrir de transaction d'écriture si possible
      const existing = this.findByIdempotency(input.userId, idempotencyKey);
      if (existing) {
        return { ...existing, idempotentReplay: true };
      }

      if (this.onBeforeProcess) {
        await this.onBeforeProcess();
      }

      return this.processNewPayment({
        userId: input.userId,
        amount,
        idempotencyKey,
        simulateFailure,
      });
    });
  }

  private processNewPayment(params: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    simulateFailure: boolean;
  }): PaymentCreateResult {
    const { userId, amount, idempotencyKey, simulateFailure } = params;
    const now = new Date().toISOString();
    const paymentId = randomUUID();
    const reference = `PAY-${paymentId.replace(/-/g, "").slice(0, 16).toUpperCase()}`;

    // Acquiert immédiatement un verrou d'écriture afin que des requêtes concurrentes
    // ne puissent pas entrelacer lecture, vérification et écriture sur le même solde.
    this.db.exec("BEGIN IMMEDIATE");

    try {
      // Re-vérifie l'idempotence sous le verrou d'écriture (concurrence entre deux premières requêtes)
      const raced = this.findByIdempotency(userId, idempotencyKey);
      if (raced) {
        this.db.exec("COMMIT");
        return { ...raced, idempotentReplay: true };
      }

      const user = this.db
        .prepare(`SELECT id, balance FROM users WHERE id = ?`)
        .get(userId) as UserBalanceRow | undefined;

      if (!user) {
        this.db.exec("ROLLBACK");
        throw new NotFoundError(`Utilisateur introuvable : ${userId}`);
      }

      if (user.balance < amount) {
        this.db
          .prepare(
            `INSERT INTO payments
               (id, reference, user_id, amount, status, idempotency_key,
                error_message, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'REJECTED', ?, ?, ?, ?)`,
          )
          .run(
            paymentId,
            reference,
            userId,
            amount,
            idempotencyKey,
            "Solde insuffisant",
            now,
            now,
          );

        this.db.exec("COMMIT");
        return { ...this.getByReference(reference), idempotentReplay: false };
      }

      // Débit + insertion du paiement en attente dans la même transaction
      this.db
        .prepare(
          `INSERT INTO payments
             (id, reference, user_id, amount, status, idempotency_key,
              error_message, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'PENDING', ?, NULL, ?, ?)`,
        )
        .run(paymentId, reference, userId, amount, idempotencyKey, now, now);

      this.db
        .prepare(
          `UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?`,
        )
        .run(amount, userId, amount);

      // Point d'interruption pour simuler un échec : toujours sous BEGIN IMMEDIATE + mutex
      // afin qu'un autre paiement du même utilisateur ne puisse pas encore modifier le solde.
      if (simulateFailure) {
        throw new Error("Erreur technique simulée pendant le traitement du paiement");
      }

      const updatedAt = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE payments SET status = 'COMPLETED', updated_at = ? WHERE id = ?`,
        )
        .run(updatedAt, paymentId);

      this.db.exec("COMMIT");
      return { ...this.getByReference(reference), idempotentReplay: false };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // La transaction est peut-être déjà fermée
      }

      if (err instanceof NotFoundError || err instanceof ValidationError) {
        throw err;
      }

      // Scénario E : enregistrer FAILED sans débiter (le solde a déjà été restauré par ROLLBACK)
      const failedAt = new Date().toISOString();
      const message =
        err instanceof Error
          ? err.message
          : "Erreur inconnue pendant le traitement du paiement";

      // Une autre requête concurrente a peut-être gagné la course d'idempotence après le rollback
      const existing = this.findByIdempotency(userId, idempotencyKey);
      if (existing) {
        return { ...existing, idempotentReplay: true };
      }

      try {
        this.db
          .prepare(
            `INSERT INTO payments
               (id, reference, user_id, amount, status, idempotency_key,
                error_message, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'FAILED', ?, ?, ?, ?)`,
          )
          .run(
            paymentId,
            reference,
            userId,
            amount,
            idempotencyKey,
            message,
            failedAt,
            failedAt,
          );
      } catch (insertErr) {
        const again = this.findByIdempotency(userId, idempotencyKey);
        if (again) {
          return { ...again, idempotentReplay: true };
        }
        throw insertErr;
      }

      return { ...this.getByReference(reference), idempotentReplay: false };
    }
  }
}
