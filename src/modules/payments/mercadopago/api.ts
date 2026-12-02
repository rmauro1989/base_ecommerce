/**
 * Cliente mínimo de la API de Órdenes de Mercado Pago (Checkout Pro).
 * Docs: https://www.mercadopago.cl/developers/es/docs/checkout-pro-orders
 *
 * Sin SDK: son 4 llamadas HTTP y así no dependemos de su versión.
 * El token vive solo en MERCADOPAGO_ACCESS_TOKEN.
 */

const API = "https://api.mercadopago.com";

export type MpOrderStatus = "created" | "processing" | "action_required" | "processed" | "failed" | "canceled" | "expired" | "refunded" | "charged_back";

export type MpOrder = {
  id: string;
  status: MpOrderStatus | string;
  status_detail?: string;
  external_reference?: string;
  total_amount?: string;
  total_paid_amount?: string;
  currency?: string;
  checkout_url?: string;
  transactions?: {
    payments?: { id: string; status?: string; status_detail?: string; amount?: string; paid_amount?: string; payment_method?: { id?: string; type?: string; installments?: number } }[];
  };
};

export type CreateOrderInput = {
  externalReference: string;
  totalAmount: number;
  title: string;
  payerEmail: string;
  /** Duración ISO 8601, ej. "PT60M" */
  expirationTime: string;
  returnUrl: string;
  statementDescriptor?: string;
};

export class MercadoPagoError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export function mpAccessToken(): string | null {
  return process.env.MERCADOPAGO_ACCESS_TOKEN?.trim() || null;
}

async function mpFetch<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const token = mpAccessToken();
  if (!token) throw new MercadoPagoError("MERCADOPAGO_ACCESS_TOKEN no está configurado", 0, null);
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.idempotencyKey ? { "X-Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
    throw new MercadoPagoError(`Mercado Pago: ${msg}`, res.status, data);
  }
  return data as T;
}

/** Cuerpo de POST /v1/orders (exportado para tests). */
export function buildOrderBody(i: CreateOrderInput) {
  const amount = String(Math.round(i.totalAmount)); // CLP: entero, sin decimales
  return {
    type: "online",
    processing_mode: "manual",
    total_amount: amount,
    external_reference: i.externalReference,
    expiration_time: i.expirationTime,
    payer: { email: i.payerEmail },
    items: [{ title: i.title.slice(0, 250), unit_price: amount, quantity: 1 }],
    config: {
      ...(i.statementDescriptor ? { statement_descriptor: i.statementDescriptor } : {}),
      online: { success_url: i.returnUrl, failure_url: i.returnUrl, pending_url: i.returnUrl, auto_return: "all" },
    },
  };
}

export function createOrder(i: CreateOrderInput, idempotencyKey: string) {
  return mpFetch<MpOrder>("/v1/orders", { method: "POST", body: buildOrderBody(i), idempotencyKey });
}

export function getOrder(id: string) {
  return mpFetch<MpOrder>(`/v1/orders/${encodeURIComponent(id)}`);
}

/** Solo órdenes "created" o "action_required" (aún sin pago). */
export function cancelOrder(id: string, idempotencyKey: string) {
  return mpFetch<MpOrder>(`/v1/orders/${encodeURIComponent(id)}/cancel`, { method: "POST", idempotencyKey });
}

/** Reembolso total (cuerpo vacío). */
export function refundOrder(id: string, idempotencyKey: string) {
  return mpFetch<MpOrder>(`/v1/orders/${encodeURIComponent(id)}/refund`, { method: "POST", idempotencyKey });
}
