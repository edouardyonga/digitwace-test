import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import {
  assertNonNegativeAmount,
  MoneyError,
  parseAmount,
} from "../money.js";
import type { CreateUserInput, User } from "../types.js";

interface UserRow {
  id: string;
  name: string;
  balance: number;
  created_at: string;
}

function mapUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    balance: row.balance,
    createdAt: row.created_at,
  };
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class UserService {
  constructor(private readonly db: Db) {}

  create(input: CreateUserInput): User {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new ValidationError("Le nom est obligatoire");
    }

    let initialBalance: number;
    try {
      initialBalance = parseAmount(input.initialBalance, "initialBalance");
      assertNonNegativeAmount(initialBalance, "initialBalance");
    } catch (err) {
      if (err instanceof MoneyError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }

    const user: User = {
      id: randomUUID(),
      name,
      balance: initialBalance,
      createdAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO users (id, name, balance, created_at)
         VALUES (@id, @name, @balance, @createdAt)`,
      )
      .run(user);

    return user;
  }

  getById(id: string): User {
    const row = this.db
      .prepare(
        `SELECT id, name, balance, created_at FROM users WHERE id = ?`,
      )
      .get(id) as UserRow | undefined;

    if (!row) {
      throw new NotFoundError(`Utilisateur introuvable : ${id}`);
    }
    return mapUser(row);
  }

  getBalance(id: string): { userId: string; balance: number } {
    const user = this.getById(id);
    return { userId: user.id, balance: user.balance };
  }
}
