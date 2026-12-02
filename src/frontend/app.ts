type PaymentStatus = "PENDING" | "COMPLETED" | "REJECTED" | "FAILED";

interface User {
  id: string;
  name: string;
  balance: number;
  createdAt: string;
}

interface Payment {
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

interface PaymentCreateResult extends Payment {
  idempotentReplay: boolean;
}

interface BalanceResponse {
  userId: string;
  balance: number;
}

interface ApiErrorBody {
  error?: string;
}

class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;

  constructor(message: string, status: number, body: ApiErrorBody) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

const SESSION_KEY = "digitwace.userId";

const STATUS_LABELS: Record<PaymentStatus, string> = {
  PENDING: "En attente",
  COMPLETED: "Effectué",
  REJECTED: "Refusé",
  FAILED: "Échoué",
};

function formatStatus(status: PaymentStatus): string {
  return STATUS_LABELS[status] ?? status;
}

const onboarding = el<HTMLElement>("onboarding");
const consoleScreen = el<HTMLElement>("console");
const createUserForm = el<HTMLFormElement>("create-user-form");
const onboardError = el<HTMLElement>("onboard-error");
const holderName = el<HTMLElement>("holder-name");
const holderIdShort = el<HTMLElement>("holder-id-short");
const balanceBlock = el<HTMLElement>("balance-block");
const balanceValue = el<HTMLElement>("balance-value");
const journal = el<HTMLElement>("journal");
const btnPay = el<HTMLButtonElement>("btn-pay");
const btnReset = el<HTMLButtonElement>("btn-reset");
const btnRefresh = el<HTMLButtonElement>("btn-refresh");
const btnCopyId = el<HTMLButtonElement>("btn-copy-id");
const btnLookupToggle = el<HTMLButtonElement>("btn-lookup-toggle");
const lookupForm = el<HTMLFormElement>("lookup-form");
const lookupFeedback = el<HTMLElement>("lookup-feedback");
const payOverlay = el<HTMLElement>("pay-overlay");
const paymentForm = el<HTMLFormElement>("payment-form");
const payFeedback = el<HTMLElement>("pay-feedback");
const payDetails = el<HTMLDetailsElement>("pay-details");
const payDetailsBody = el<HTMLElement>("pay-details-body");
const btnPayClose = el<HTMLButtonElement>("btn-pay-close");
const btnPayCancel = el<HTMLButtonElement>("btn-pay-cancel");
const toastEl = el<HTMLElement>("toast");

let currentUser: User | null = null;
let highlightReference: string | null = null;
let toastTimer: number | undefined;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Élément introuvable #${id}`);
  }
  return node as T;
}

function formatAmount(n: number): string {
  return new Intl.NumberFormat("fr-FR").format(n);
}

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function truncateId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  const body = (await response.json().catch(() => ({}))) as T & ApiErrorBody;
  if (!response.ok) {
    throw new ApiError(
      body.error || response.statusText || "Échec de la requête",
      response.status,
      body,
    );
  }
  return body;
}

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2800);
}

function setFeedback(
  node: HTMLElement,
  message: string,
  kind: "ok" | "warn" | "error",
): void {
  node.hidden = false;
  node.textContent = message;
  node.classList.remove("is-ok", "is-warn", "is-error");
  node.classList.add(
    kind === "ok" ? "is-ok" : kind === "warn" ? "is-warn" : "is-error",
  );
}

function clearFeedback(node: HTMLElement): void {
  node.hidden = true;
  node.textContent = "";
  node.classList.remove("is-ok", "is-warn", "is-error");
}

function saveSession(userId: string): void {
  localStorage.setItem(SESSION_KEY, userId);
}

function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

function readSession(): string | null {
  return localStorage.getItem(SESSION_KEY);
}

function showOnboarding(): void {
  onboarding.hidden = false;
  consoleScreen.hidden = true;
  closePaySheet();
}

function showConsole(): void {
  onboarding.hidden = true;
  consoleScreen.hidden = false;
}

function openPaySheet(): void {
  clearFeedback(payFeedback);
  payDetails.hidden = true;
  payDetailsBody.textContent = "";
  payOverlay.hidden = false;
  const amountInput = paymentForm.elements.namedItem(
    "amount",
  ) as HTMLInputElement | null;
  amountInput?.focus();
}

function closePaySheet(): void {
  payOverlay.hidden = true;
}

function setBalance(value: number, opts: { pulse?: boolean } = {}): void {
  balanceValue.textContent = formatAmount(value);
  balanceBlock.classList.remove("is-entering", "is-pulse");
  // Force un recalcul de mise en page pour rejouer les animations
  void balanceBlock.offsetWidth;
  balanceBlock.classList.add(opts.pulse ? "is-pulse" : "is-entering");
}

function renderJournal(payments: Payment[]): void {
  if (!payments.length) {
    journal.innerHTML =
      '<p class="journal-empty">Aucune opération pour le moment.</p>';
    return;
  }

  journal.innerHTML = payments
    .map((p, index) => {
      const highlighted =
        highlightReference && p.reference === highlightReference
          ? " is-highlight"
          : "";
      const delay = `style="animation-delay:${Math.min(index, 8) * 40}ms"`;
      return `
      <article class="journal-row${highlighted}" data-ref="${escapeAttr(p.reference)}" ${delay}>
        <span class="journal-dot ${p.status}" aria-hidden="true"></span>
        <div class="journal-main">
          <div class="journal-amount">${formatAmount(p.amount)} FCFA</div>
          <div class="journal-meta">${escapeHtml(p.reference)} · ${escapeHtml(p.idempotencyKey)} · ${formatTime(p.createdAt)}</div>
          ${
            p.errorMessage
              ? `<div class="journal-error">${escapeHtml(p.errorMessage)}</div>`
              : ""
          }
        </div>
        <span class="journal-status ${p.status}">${formatStatus(p.status)}</span>
      </article>`;
    })
    .join("");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll("'", "&#39;");
}

async function refreshConsole(opts: { pulse?: boolean } = {}): Promise<void> {
  if (!currentUser) return;

  const [user, bal, payments] = await Promise.all([
    api<User>(`/users/${encodeURIComponent(currentUser.id)}`),
    api<BalanceResponse>(
      `/users/${encodeURIComponent(currentUser.id)}/balance`,
    ),
    api<Payment[]>(`/users/${encodeURIComponent(currentUser.id)}/payments`),
  ]);

  currentUser = user;
  holderName.textContent = user.name;
  holderIdShort.textContent = truncateId(user.id);
  setBalance(bal.balance, opts);
  renderJournal(payments);
}

async function bootWithUserId(userId: string): Promise<void> {
  try {
    const user = await api<User>(`/users/${encodeURIComponent(userId)}`);
    currentUser = user;
    saveSession(user.id);
    showConsole();
    await refreshConsole();
  } catch {
    clearSession();
    currentUser = null;
    showOnboarding();
  }
}

createUserForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  onboardError.hidden = true;
  const form = new FormData(createUserForm);
  const name = String(form.get("name") ?? "").trim();
  const initialBalance = Number(form.get("initialBalance"));

  try {
    const user = await api<User>("/users", {
      method: "POST",
      body: JSON.stringify({ name, initialBalance }),
    });
    currentUser = user;
    saveSession(user.id);
    showToast(`Compte ouvert — ${formatAmount(user.balance)} FCFA`);
    showConsole();
    await refreshConsole();
  } catch (err) {
    const message =
      err instanceof ApiError ? err.message : "Impossible de créer le compte";
    onboardError.hidden = false;
    onboardError.textContent = message;
  }
});

btnPay.addEventListener("click", () => openPaySheet());
btnPayClose.addEventListener("click", () => closePaySheet());
btnPayCancel.addEventListener("click", () => closePaySheet());

payOverlay.addEventListener("click", (event) => {
  if (event.target === payOverlay) {
    closePaySheet();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !payOverlay.hidden) {
    closePaySheet();
  }
});

paymentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) return;

  clearFeedback(payFeedback);
  payDetails.hidden = true;

  const form = new FormData(paymentForm);
  const amount = Number(form.get("amount"));
  const idempotencyKey = String(form.get("idempotencyKey") ?? "").trim();
  const simulateFailure = form.get("simulateFailure") === "on";

  try {
    const payment = await api<PaymentCreateResult>("/payments", {
      method: "POST",
      body: JSON.stringify({
        userId: currentUser.id,
        amount,
        idempotencyKey,
        simulateFailure,
      }),
    });

    highlightReference = payment.reference;
    payDetailsBody.textContent = JSON.stringify(payment, null, 2);
    payDetails.hidden = false;

    if (payment.idempotentReplay) {
      const amountNote =
        payment.amount !== amount
          ? ` (montant initial ${formatAmount(payment.amount)} FCFA)`
          : "";

      if (payment.status === "COMPLETED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente · ${payment.reference}${amountNote} — déjà payé, aucun nouveau débit`,
          "warn",
        );
        showToast("Rejoue idempotente · aucun nouveau débit");
      } else if (payment.status === "REJECTED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente · ${payment.reference}${amountNote} — déjà refusé (${payment.errorMessage || "Solde insuffisant"})`,
          "warn",
        );
        showToast("Rejoue idempotente · déjà refusé");
      } else if (payment.status === "FAILED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente · ${payment.reference}${amountNote} — déjà en échec (aucun débit)`,
          "error",
        );
        showToast("Rejoue idempotente · déjà en échec");
      } else {
        setFeedback(
          payFeedback,
          `Rejoue idempotente · ${payment.reference}${amountNote} (${formatStatus(payment.status)})`,
          "warn",
        );
      }
      await refreshConsole();
    } else if (payment.status === "COMPLETED") {
      setFeedback(
        payFeedback,
        `Paiement confirmé · ${payment.reference}`,
        "ok",
      );
      await refreshConsole({ pulse: true });
      showToast(`− ${formatAmount(payment.amount)} FCFA`);
      window.setTimeout(() => closePaySheet(), 700);
    } else if (payment.status === "REJECTED") {
      setFeedback(
        payFeedback,
        payment.errorMessage || "Solde insuffisant",
        "warn",
      );
      await refreshConsole();
    } else if (payment.status === "FAILED") {
      setFeedback(
        payFeedback,
        payment.errorMessage || "Erreur technique — aucun débit",
        "error",
      );
      await refreshConsole();
    } else {
      setFeedback(
        payFeedback,
        `Statut : ${formatStatus(payment.status)}`,
        "warn",
      );
      await refreshConsole();
    }
  } catch (err) {
    const message =
      err instanceof ApiError ? err.message : "Paiement impossible";
    setFeedback(payFeedback, message, "error");
  }
});

btnLookupToggle.addEventListener("click", () => {
  lookupForm.hidden = !lookupForm.hidden;
  clearFeedback(lookupFeedback);
  if (!lookupForm.hidden) {
    const input = el<HTMLInputElement>("lookup-reference");
    input.focus();
  }
});

lookupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(lookupForm);
  const reference = String(form.get("reference") ?? "").trim();
  clearFeedback(lookupFeedback);

  try {
    const payment = await api<Payment>(
      `/payments/${encodeURIComponent(reference)}`,
    );
    highlightReference = payment.reference;
    setFeedback(
      lookupFeedback,
      `${formatStatus(payment.status)} · ${formatAmount(payment.amount)} FCFA`,
      payment.status === "COMPLETED"
        ? "ok"
        : payment.status === "FAILED"
          ? "error"
          : "warn",
    );

    if (currentUser && payment.userId === currentUser.id) {
      await refreshConsole();
    } else if (currentUser) {
      // La référence appartient à un autre compte — afficher quand même le résumé
      showToast("Référence trouvée (autre compte)");
    }
  } catch (err) {
    const message =
      err instanceof ApiError ? err.message : "Référence introuvable";
    setFeedback(lookupFeedback, message, "error");
  }
});

btnRefresh.addEventListener("click", async () => {
  try {
    await refreshConsole();
    showToast("Journal actualisé");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Actualisation échouée");
  }
});

btnReset.addEventListener("click", () => {
  clearSession();
  currentUser = null;
  highlightReference = null;
  createUserForm.reset();
  const balanceInput = createUserForm.elements.namedItem(
    "initialBalance",
  ) as HTMLInputElement | null;
  if (balanceInput) balanceInput.value = "100000";
  showOnboarding();
});

btnCopyId.addEventListener("click", async () => {
  if (!currentUser) return;
  try {
    await navigator.clipboard.writeText(currentUser.id);
    showToast("Identifiant copié");
  } catch {
    showToast(currentUser.id);
  }
});

async function init(): Promise<void> {
  const existing = readSession();
  if (existing) {
    await bootWithUserId(existing);
  } else {
    showOnboarding();
  }
}

void init();
