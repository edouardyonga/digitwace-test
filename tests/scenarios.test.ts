import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDatabase, type Db } from "../src/db.js";
import { buildApp, createServices, type AppServices } from "../src/app.js";

interface UserResponse {
  id: string;
  name: string;
  balance: number;
}

interface PaymentResponse {
  id: string;
  reference: string;
  userId: string;
  amount: number;
  status: string;
  idempotencyKey: string;
  errorMessage: string | null;
  idempotentReplay?: boolean;
}

describe("Scénarios de paiement A–E", () => {
  let db: Db;
  let app: FastifyInstance;
  let services: AppServices;

  beforeEach(async () => {
    db = await createDatabase(":memory:");
    services = createServices(db);
    app = await buildApp(db, services);
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  async function createUser(name: string, initialBalance: number) {
    const res = await app.inject({
      method: "POST",
      url: "/users",
      payload: { name, initialBalance },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as UserResponse;
  }

  async function pay(
    userId: string,
    amount: number,
    idempotencyKey: string,
    simulateFailure = false,
  ) {
    return app.inject({
      method: "POST",
      url: "/payments",
      payload: { userId, amount, idempotencyKey, simulateFailure },
    });
  }

  async function balance(userId: string) {
    const res = await app.inject({
      method: "GET",
      url: `/users/${userId}/balance`,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { userId: string; balance: number };
  }

  it("Scénario A — paiement normal", async () => {
    const user = await createUser("Alice", 100_000);

    const res = await pay(user.id, 30_000, "order-A");
    expect(res.statusCode).toBe(200);

    const payment = res.json() as PaymentResponse;
    expect(payment.status).toBe("COMPLETED");
    expect(payment.amount).toBe(30_000);
    expect(payment.reference).toMatch(/^PAY-/);
    expect(payment.idempotentReplay).toBe(false);

    const bal = await balance(user.id);
    expect(bal.balance).toBe(70_000);

    const lookup = await app.inject({
      method: "GET",
      url: `/payments/${payment.reference}`,
    });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toMatchObject({
      reference: payment.reference,
      status: "COMPLETED",
    });

    const history = await app.inject({
      method: "GET",
      url: `/users/${user.id}/payments`,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json()).toHaveLength(1);
  });

  it("Scénario B — solde insuffisant", async () => {
    const user = await createUser("Bob", 20_000);

    const res = await pay(user.id, 35_000, "order-B");
    expect(res.statusCode).toBe(200);

    const payment = res.json() as PaymentResponse;
    expect(payment.status).toBe("REJECTED");
    expect(payment.errorMessage).toMatch(/insuffisant/i);
    expect(payment.idempotentReplay).toBe(false);

    const bal = await balance(user.id);
    expect(bal.balance).toBe(20_000);
  });

  it("Scénario C — demande répétée (idempotence)", async () => {
    const user = await createUser("Carol", 100_000);

    const first = await pay(user.id, 25_000, "same-key");
    const second = await pay(user.id, 25_000, "same-key");
    const thirdDifferentAmount = await pay(user.id, 50_000, "same-key");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(thirdDifferentAmount.statusCode).toBe(200);

    const p1 = first.json() as PaymentResponse;
    const p2 = second.json() as PaymentResponse;
    const p3 = thirdDifferentAmount.json() as PaymentResponse;

    expect(p1.id).toBe(p2.id);
    expect(p1.reference).toBe(p2.reference);
    expect(p1.status).toBe("COMPLETED");
    expect(p2.status).toBe("COMPLETED");
    expect(p1.idempotentReplay).toBe(false);
    expect(p2.idempotentReplay).toBe(true);

    // La même clé d'idempotence avec un montant différent retourne toujours la transaction initiale
    expect(p3.id).toBe(p1.id);
    expect(p3.reference).toBe(p1.reference);
    expect(p3.amount).toBe(25_000);
    expect(p3.status).toBe("COMPLETED");
    expect(p3.idempotentReplay).toBe(true);

    const bal = await balance(user.id);
    expect(bal.balance).toBe(75_000);

    const history = await app.inject({
      method: "GET",
      url: `/users/${user.id}/payments`,
    });
    expect(history.json()).toHaveLength(1);
  });

  it("Scénario D — demandes simultanées", async () => {
    const user = await createUser("Dana", 100_000);

    // Force le chevauchement des traitements avant qu'aucun n'écrive
    services.payments.onBeforeProcess = async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    };

    const [r1, r2] = await Promise.all([
      pay(user.id, 80_000, "concurrent-80"),
      pay(user.id, 50_000, "concurrent-50"),
    ]);

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);

    const payments = [r1.json(), r2.json()] as PaymentResponse[];
    const completed = payments.filter((p) => p.status === "COMPLETED");
    const rejected = payments.filter((p) => p.status === "REJECTED");

    expect(completed).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const bal = await balance(user.id);
    const expected =
      completed[0].amount === 80_000 ? 20_000 : 50_000;
    expect(bal.balance).toBe(expected);
    // Jamais à découvert : 100k - 80k - 50k donnerait -30k
    expect(bal.balance).toBeGreaterThanOrEqual(0);
    expect([20_000, 50_000]).toContain(bal.balance);
  });

  it("Scénario E — erreur pendant le traitement", async () => {
    const user = await createUser("Eve", 100_000);

    const res = await pay(user.id, 40_000, "order-E-fail", true);
    expect(res.statusCode).toBe(200);

    const payment = res.json() as PaymentResponse;
    expect(payment.status).toBe("FAILED");
    expect(payment.errorMessage).toMatch(/simulée/i);
    expect(payment.idempotentReplay).toBe(false);

    const bal = await balance(user.id);
    expect(bal.balance).toBe(100_000);

    // Une nouvelle tentative sans erreur doit réussir avec une nouvelle clé d'idempotence
    // (la même clé rejouerait FAILED — comportement voulu : le client doit utiliser une nouvelle clé)
    const retrySameKey = await pay(user.id, 40_000, "order-E-fail", false);
    expect(retrySameKey.json().status).toBe("FAILED");
    expect(retrySameKey.json().idempotentReplay).toBe(true);
    expect((await balance(user.id)).balance).toBe(100_000);

    const retry = await pay(user.id, 40_000, "order-E-ok", false);
    expect(retry.json().status).toBe("COMPLETED");
    expect(retry.json().idempotentReplay).toBe(false);
    expect((await balance(user.id)).balance).toBe(60_000);
  });

  it("rejette les montants non entiers / invalides", async () => {
    const user = await createUser("Frank", 10_000);

    const floatPay = await pay(user.id, 10.5 as unknown as number, "bad-float");
    expect(floatPay.statusCode).toBe(400);

    const zero = await app.inject({
      method: "POST",
      url: "/payments",
      payload: {
        userId: user.id,
        amount: 0,
        idempotencyKey: "zero",
      },
    });
    expect(zero.statusCode).toBe(400);

    const badUser = await app.inject({
      method: "POST",
      url: "/users",
      payload: { name: "X", initialBalance: -1 },
    });
    expect(badUser.statusCode).toBe(400);
  });
});
