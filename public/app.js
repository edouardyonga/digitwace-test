var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// src/frontend/app.ts
var ApiError = class extends Error {
  constructor(message, status, body) {
    super(message);
    __publicField(this, "status");
    __publicField(this, "body");
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
};
var SESSION_KEY = "digitwace.userId";
var STATUS_LABELS = {
  PENDING: "En attente",
  COMPLETED: "Effectu\xE9",
  REJECTED: "Refus\xE9",
  FAILED: "\xC9chou\xE9"
};
function formatStatus(status) {
  return STATUS_LABELS[status] ?? status;
}
var onboarding = el("onboarding");
var consoleScreen = el("console");
var createUserForm = el("create-user-form");
var onboardError = el("onboard-error");
var holderName = el("holder-name");
var holderIdShort = el("holder-id-short");
var balanceBlock = el("balance-block");
var balanceValue = el("balance-value");
var journal = el("journal");
var btnPay = el("btn-pay");
var btnReset = el("btn-reset");
var btnRefresh = el("btn-refresh");
var btnCopyId = el("btn-copy-id");
var btnLookupToggle = el("btn-lookup-toggle");
var lookupForm = el("lookup-form");
var lookupFeedback = el("lookup-feedback");
var payOverlay = el("pay-overlay");
var paymentForm = el("payment-form");
var payFeedback = el("pay-feedback");
var payDetails = el("pay-details");
var payDetailsBody = el("pay-details-body");
var btnPayClose = el("btn-pay-close");
var btnPayCancel = el("btn-pay-cancel");
var toastEl = el("toast");
var currentUser = null;
var highlightReference = null;
var toastTimer;
function el(id) {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`\xC9l\xE9ment introuvable #${id}`);
  }
  return node;
}
function formatAmount(n) {
  return new Intl.NumberFormat("fr-FR").format(n);
}
function formatTime(iso) {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
function truncateId(id) {
  return id.length <= 12 ? id : `${id.slice(0, 8)}\u2026${id.slice(-4)}`;
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers ?? {}
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      body.error || response.statusText || "\xC9chec de la requ\xEAte",
      response.status,
      body
    );
  }
  return body;
}
function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2800);
}
function setFeedback(node, message, kind) {
  node.hidden = false;
  node.textContent = message;
  node.classList.remove("is-ok", "is-warn", "is-error");
  node.classList.add(
    kind === "ok" ? "is-ok" : kind === "warn" ? "is-warn" : "is-error"
  );
}
function clearFeedback(node) {
  node.hidden = true;
  node.textContent = "";
  node.classList.remove("is-ok", "is-warn", "is-error");
}
function saveSession(userId) {
  localStorage.setItem(SESSION_KEY, userId);
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}
function readSession() {
  return localStorage.getItem(SESSION_KEY);
}
function showOnboarding() {
  onboarding.hidden = false;
  consoleScreen.hidden = true;
  closePaySheet();
}
function showConsole() {
  onboarding.hidden = true;
  consoleScreen.hidden = false;
}
function openPaySheet() {
  clearFeedback(payFeedback);
  payDetails.hidden = true;
  payDetailsBody.textContent = "";
  payOverlay.hidden = false;
  const amountInput = paymentForm.elements.namedItem(
    "amount"
  );
  amountInput?.focus();
}
function closePaySheet() {
  payOverlay.hidden = true;
}
function setBalance(value, opts = {}) {
  balanceValue.textContent = formatAmount(value);
  balanceBlock.classList.remove("is-entering", "is-pulse");
  void balanceBlock.offsetWidth;
  balanceBlock.classList.add(opts.pulse ? "is-pulse" : "is-entering");
}
function renderJournal(payments) {
  if (!payments.length) {
    journal.innerHTML = '<p class="journal-empty">Aucune op\xE9ration pour le moment.</p>';
    return;
  }
  journal.innerHTML = payments.map((p, index) => {
    const highlighted = highlightReference && p.reference === highlightReference ? " is-highlight" : "";
    const delay = `style="animation-delay:${Math.min(index, 8) * 40}ms"`;
    return `
      <article class="journal-row${highlighted}" data-ref="${escapeAttr(p.reference)}" ${delay}>
        <span class="journal-dot ${p.status}" aria-hidden="true"></span>
        <div class="journal-main">
          <div class="journal-amount">${formatAmount(p.amount)} FCFA</div>
          <div class="journal-meta">${escapeHtml(p.reference)} \xB7 ${escapeHtml(p.idempotencyKey)} \xB7 ${formatTime(p.createdAt)}</div>
          ${p.errorMessage ? `<div class="journal-error">${escapeHtml(p.errorMessage)}</div>` : ""}
        </div>
        <span class="journal-status ${p.status}">${formatStatus(p.status)}</span>
      </article>`;
  }).join("");
}
function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function escapeAttr(value) {
  return escapeHtml(value).replaceAll("'", "&#39;");
}
async function refreshConsole(opts = {}) {
  if (!currentUser) return;
  const [user, bal, payments] = await Promise.all([
    api(`/users/${encodeURIComponent(currentUser.id)}`),
    api(
      `/users/${encodeURIComponent(currentUser.id)}/balance`
    ),
    api(`/users/${encodeURIComponent(currentUser.id)}/payments`)
  ]);
  currentUser = user;
  holderName.textContent = user.name;
  holderIdShort.textContent = truncateId(user.id);
  setBalance(bal.balance, opts);
  renderJournal(payments);
}
async function bootWithUserId(userId) {
  try {
    const user = await api(`/users/${encodeURIComponent(userId)}`);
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
    const user = await api("/users", {
      method: "POST",
      body: JSON.stringify({ name, initialBalance })
    });
    currentUser = user;
    saveSession(user.id);
    showToast(`Compte ouvert \u2014 ${formatAmount(user.balance)} FCFA`);
    showConsole();
    await refreshConsole();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : "Impossible de cr\xE9er le compte";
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
    const payment = await api("/payments", {
      method: "POST",
      body: JSON.stringify({
        userId: currentUser.id,
        amount,
        idempotencyKey,
        simulateFailure
      })
    });
    highlightReference = payment.reference;
    payDetailsBody.textContent = JSON.stringify(payment, null, 2);
    payDetails.hidden = false;
    if (payment.idempotentReplay) {
      const amountNote = payment.amount !== amount ? ` (montant initial ${formatAmount(payment.amount)} FCFA)` : "";
      if (payment.status === "COMPLETED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente \xB7 ${payment.reference}${amountNote} \u2014 d\xE9j\xE0 pay\xE9, aucun nouveau d\xE9bit`,
          "warn"
        );
        showToast("Rejoue idempotente \xB7 aucun nouveau d\xE9bit");
      } else if (payment.status === "REJECTED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente \xB7 ${payment.reference}${amountNote} \u2014 d\xE9j\xE0 refus\xE9 (${payment.errorMessage || "Solde insuffisant"})`,
          "warn"
        );
        showToast("Rejoue idempotente \xB7 d\xE9j\xE0 refus\xE9");
      } else if (payment.status === "FAILED") {
        setFeedback(
          payFeedback,
          `Rejoue idempotente \xB7 ${payment.reference}${amountNote} \u2014 d\xE9j\xE0 en \xE9chec (aucun d\xE9bit)`,
          "error"
        );
        showToast("Rejoue idempotente \xB7 d\xE9j\xE0 en \xE9chec");
      } else {
        setFeedback(
          payFeedback,
          `Rejoue idempotente \xB7 ${payment.reference}${amountNote} (${formatStatus(payment.status)})`,
          "warn"
        );
      }
      await refreshConsole();
    } else if (payment.status === "COMPLETED") {
      setFeedback(
        payFeedback,
        `Paiement confirm\xE9 \xB7 ${payment.reference}`,
        "ok"
      );
      await refreshConsole({ pulse: true });
      showToast(`\u2212 ${formatAmount(payment.amount)} FCFA`);
      window.setTimeout(() => closePaySheet(), 700);
    } else if (payment.status === "REJECTED") {
      setFeedback(
        payFeedback,
        payment.errorMessage || "Solde insuffisant",
        "warn"
      );
      await refreshConsole();
    } else if (payment.status === "FAILED") {
      setFeedback(
        payFeedback,
        payment.errorMessage || "Erreur technique \u2014 aucun d\xE9bit",
        "error"
      );
      await refreshConsole();
    } else {
      setFeedback(
        payFeedback,
        `Statut : ${formatStatus(payment.status)}`,
        "warn"
      );
      await refreshConsole();
    }
  } catch (err) {
    const message = err instanceof ApiError ? err.message : "Paiement impossible";
    setFeedback(payFeedback, message, "error");
  }
});
btnLookupToggle.addEventListener("click", () => {
  lookupForm.hidden = !lookupForm.hidden;
  clearFeedback(lookupFeedback);
  if (!lookupForm.hidden) {
    const input = el("lookup-reference");
    input.focus();
  }
});
lookupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(lookupForm);
  const reference = String(form.get("reference") ?? "").trim();
  clearFeedback(lookupFeedback);
  try {
    const payment = await api(
      `/payments/${encodeURIComponent(reference)}`
    );
    highlightReference = payment.reference;
    setFeedback(
      lookupFeedback,
      `${formatStatus(payment.status)} \xB7 ${formatAmount(payment.amount)} FCFA`,
      payment.status === "COMPLETED" ? "ok" : payment.status === "FAILED" ? "error" : "warn"
    );
    if (currentUser && payment.userId === currentUser.id) {
      await refreshConsole();
    } else if (currentUser) {
      showToast("R\xE9f\xE9rence trouv\xE9e (autre compte)");
    }
  } catch (err) {
    const message = err instanceof ApiError ? err.message : "R\xE9f\xE9rence introuvable";
    setFeedback(lookupFeedback, message, "error");
  }
});
btnRefresh.addEventListener("click", async () => {
  try {
    await refreshConsole();
    showToast("Journal actualis\xE9");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Actualisation \xE9chou\xE9e");
  }
});
btnReset.addEventListener("click", () => {
  clearSession();
  currentUser = null;
  highlightReference = null;
  createUserForm.reset();
  const balanceInput = createUserForm.elements.namedItem(
    "initialBalance"
  );
  if (balanceInput) balanceInput.value = "100000";
  showOnboarding();
});
btnCopyId.addEventListener("click", async () => {
  if (!currentUser) return;
  try {
    await navigator.clipboard.writeText(currentUser.id);
    showToast("Identifiant copi\xE9");
  } catch {
    showToast(currentUser.id);
  }
});
async function init() {
  const existing = readSession();
  if (existing) {
    await bootWithUserId(existing);
  } else {
    showOnboarding();
  }
}
void init();
