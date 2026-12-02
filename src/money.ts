/**
 * Les montants FCFA sont des francs entiers (pas de subdivision).
 * Toujours des entiers — jamais d'arithmétique flottante pour l'argent.
 */
const FIELD_LABELS: Record<string, string> = {
  amount: "Le montant",
  initialBalance: "Le solde initial",
};

function fieldLabel(fieldName: string): string {
  return FIELD_LABELS[fieldName] ?? fieldName;
}

export function parseAmount(value: unknown, fieldName = "amount"): number {
  const label = fieldLabel(fieldName);

  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new MoneyError(
        `${label} doit être un entier en FCFA (reçu : ${value})`,
      );
    }
    if (!Number.isSafeInteger(value)) {
      throw new MoneyError(`${label} dépasse la plage d'entiers sûrs`);
    }
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    if (!/^-?\d+$/.test(value.trim())) {
      throw new MoneyError(
        `${label} doit être un entier en FCFA (reçu : "${value}")`,
      );
    }
    const parsed = Number(value.trim());
    if (!Number.isSafeInteger(parsed)) {
      throw new MoneyError(`${label} dépasse la plage d'entiers sûrs`);
    }
    return parsed;
  }

  throw new MoneyError(`${label} doit être fourni sous forme d'entier`);
}

export function assertPositiveAmount(amount: number, fieldName = "amount"): void {
  if (amount <= 0) {
    throw new MoneyError(`${fieldLabel(fieldName)} doit être strictement positif`);
  }
}

export function assertNonNegativeAmount(
  amount: number,
  fieldName = "amount",
): void {
  if (amount < 0) {
    throw new MoneyError(
      `${fieldLabel(fieldName)} doit être supérieur ou égal à 0`,
    );
  }
}

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}
