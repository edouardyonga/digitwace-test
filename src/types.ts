export type PaymentStatus = "PENDING" | "COMPLETED" | "REJECTED" | "FAILED";

export interface User {
  id: string;
  name: string;
  balance: number;
  createdAt: string;
}

export interface Payment {
  id: string;
  reference: string;
  userId: string;
  amount: number;
  status: PaymentStatus;
  idempotencyKey: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Réponse de POST /payments — signale une rejoue idempotente sans nouveau débit. */
export interface PaymentCreateResult extends Payment {
  idempotentReplay: boolean;
}

export interface CreateUserInput {
  name: string;
  initialBalance: number;
}

export interface CreatePaymentInput {
  userId: string;
  amount: number;
  idempotencyKey: string;
  /** Test uniquement : force une erreur technique en cours de transaction (scénario E). */
  simulateFailure?: boolean;
}
