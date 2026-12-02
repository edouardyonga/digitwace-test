import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";
import { createDatabase, defaultDbPath } from "./db.js";
import { buildApp } from "./app.js";

let appPromise: Promise<FastifyInstance> | null = null;

async function getApp(): Promise<FastifyInstance> {
  if (!appPromise) {
    appPromise = (async () => {
      const dbPath = process.env.DB_PATH ?? defaultDbPath();
      const db = await createDatabase(dbPath);
      const app = await buildApp(db);
      await app.ready();
      return app;
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const app = await getApp();
  app.server.emit("request", req, res);
}

async function startLocalServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "0.0.0.0";
  const dbPath = process.env.DB_PATH ?? defaultDbPath();

  try {
    const app = await getApp();
    await app.listen({ port, host });
    console.log(`API de paiement à l'écoute sur http://${host}:${port}`);
    console.log(`Base de données : ${dbPath}`);
    console.log(`Interface : http://localhost:${port}/`);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

if (!process.env.VERCEL) {
  void startLocalServer();
}
