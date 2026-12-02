/**
 * Lógica pura de Mercado Pago: firma de webhooks y mapeo de estados.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaymentStatus } from "@/generated/prisma/enums";
import type { MpOrder } from "./api";

/**
 * Valida la cabecera x-signature ("ts=…,v1=…") según la documentación:
 * HMAC-SHA256(secret, "id:{data.id en minúsculas};request-id:{x-request-id};ts:{ts};")
 * Las partes ausentes se omiten del manifiesto.
 */
export function verifyWebhookSignature(opts: { xSignature: string | null; xRequestId: string | null; dataId: string | null; secret: string }): boolean {
  if (!opts.xSignature) return false;
  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of opts.xSignature.split(",")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === "ts") ts = val;
    if (key === "v1") v1 = val;
  }
  if (!ts || !v1) return false;
  const parts: string[] = [];
  if (opts.dataId) parts.push(`id:${opts.dataId.toLowerCase()}`);
  if (opts.xRequestId) parts.push(`request-id:${opts.xRequestId}`);
  parts.push(`ts:${ts}`);
  const manifest = parts.join(";") + ";";
  const expected = Buffer.from(createHmac("sha256", opts.secret).update(manifest).digest("hex"));
  const got = Buffer.from(v1);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Estado de la orden de Mercado Pago → estado de nuestro Payment. */
export function mapMpStatus(status: string): PaymentStatus {
  switch (status) {
    case "processed":
      return "AUTHORIZED";
    case "refunded":
    case "charged_back":
      return "REFUNDED";
    case "failed":
      return "FAILED";
    case "canceled":
    case "expired":
      return "CANCELLED";
    default:
      // created, processing, action_required
      return "PENDING";
  }
}

/** Para la URL de retorno: qué mensaje mostrar al cliente. */
export function returnOutcome(status: PaymentStatus): "aprobado" | "pendiente" | "rechazado" {
  if (status === "AUTHORIZED") return "aprobado";
  if (status === "FAILED" || status === "CANCELLED") return "rechazado";
  return "pendiente";
}

/** ¿La orden de MP corresponde a este pago? (referencia, monto y moneda) */
export function matchesPayment(mp: MpOrder, payment: { id: string; amount: number }): string | null {
  if (mp.external_reference !== payment.id) return "la referencia no coincide";
  if (mp.total_amount != null && Number(mp.total_amount) !== payment.amount) return `el monto no coincide (${mp.total_amount} ≠ ${payment.amount})`;
  if (mp.currency && mp.currency !== "CLP") return `moneda inesperada (${mp.currency})`;
  return null;
}

/** Duración ISO 8601 hasta el vencimiento de la reserva (mínimo 5 min). */
export function expirationFor(expiresAt: Date | null | undefined, now = new Date()): string {
  if (!expiresAt) return "PT60M";
  const minutes = Math.max(5, Math.floor((expiresAt.getTime() - now.getTime()) / 60_000));
  return `PT${minutes}M`;
}

/** Copia acotada de la orden para guardar en Payment.raw (sin datos innecesarios). */
export function rawSnapshot(mp: MpOrder) {
  return {
    id: mp.id,
    status: mp.status,
    status_detail: mp.status_detail ?? null,
    total_amount: mp.total_amount ?? null,
    total_paid_amount: mp.total_paid_amount ?? null,
    checkout_url: mp.checkout_url ?? null,
    payments: (mp.transactions?.payments ?? []).map((p) => ({
      id: p.id,
      status: p.status ?? null,
      status_detail: p.status_detail ?? null,
      amount: p.amount ?? null,
      method: p.payment_method?.id ?? null,
      type: p.payment_method?.type ?? null,
      installments: p.payment_method?.installments ?? null,
    })),
  };
}
