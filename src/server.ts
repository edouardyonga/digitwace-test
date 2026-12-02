import { createDatabase, defaultDbPath } from "./db.js";
import { buildApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const dbPath = process.env.DB_PATH ?? defaultDbPath();

const db = await createDatabase(dbPath);
const app = await buildApp(db);

try {
  await app.listen({ port, host });
  console.log(`API de paiement à l'écoute sur http://${host}:${port}`);
  console.log(`Base de données : ${dbPath}`);
  console.log(`Interface : http://localhost:${port}/`);
} catch (err) {
  console.error(err);
  process.exit(1);
}
