import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import { PaymentService } from "./services/payment.service.js";
import {
  NotFoundError,
  UserService,
  ValidationError,
} from "./services/user.service.js";
import type {
  CreatePaymentInput,
  CreateUserInput,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePublicDir(): string {
  const candidates = [
    path.join(__dirname, "..", "public"),
    path.join(__dirname, "..", "..", "public"),
    path.join(process.cwd(), "public"),
  ];
  return candidates.find((dir) => fs.existsSync(dir)) ?? candidates[0];
}

export interface AppServices {
  users: UserService;
  payments: PaymentService;
}

export function createServices(db: Db): AppServices {
  return {
    users: new UserService(db),
    payments: new PaymentService(db),
  };
}

export async function buildApp(db: Db, services: AppServices = createServices(db)) {
  const app = Fastify({ logger: false });

  await app.register(fastifyStatic, {
    root: resolvePublicDir(),
    prefix: "/",
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ValidationError) {
      return reply.status(400).send({ error: error.message });
    }
    if (error instanceof NotFoundError) {
      return reply.status(404).send({ error: error.message });
    }
    app.log.error(error);
    return reply.status(500).send({ error: "Erreur interne du serveur" });
  });

  app.post<{ Body: CreateUserInput }>("/users", async (request, reply) => {
    const user = services.users.create(request.body ?? ({} as CreateUserInput));
    return reply.status(201).send(user);
  });

  app.get<{ Params: { id: string } }>("/users/:id", async (request) => {
    return services.users.getById(request.params.id);
  });

  app.get<{ Params: { id: string } }>("/users/:id/balance", async (request) => {
    return services.users.getBalance(request.params.id);
  });

  app.get<{ Params: { id: string } }>(
    "/users/:id/payments",
    async (request) => {
      return services.payments.listByUser(request.params.id);
    },
  );

  app.post<{ Body: CreatePaymentInput }>("/payments", async (request, reply) => {
    const payment = await services.payments.create(
      request.body ?? ({} as CreatePaymentInput),
    );
    return reply.status(200).send(payment);
  });

  app.get<{ Params: { reference: string } }>(
    "/payments/:reference",
    async (request) => {
      return services.payments.getByReference(request.params.reference);
    },
  );

  app.get("/health", async () => ({ status: "ok" }));

  return app;
}
