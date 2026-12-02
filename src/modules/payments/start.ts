import "server-only";
import { db } from "@/lib/db";
import type { PaymentStart } from "./provider";
import { getProvider } from "./registry";

/** Inicia en la pasarela el pago `paymentId` (ya creado y pendiente) y guarda su id externo. */
export async function startPayment(paymentId: string, baseUrl: string): Promise<PaymentStart> {
  const payment = await db.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { order: true } });
  const provider = getProvider(payment.provider);
  if (!provider) throw new Error(`Medio de pago sin implementar: ${payment.provider}`);
  const o = payment.order;
  const start = await provider.start(
    { id: o.id, number: o.number, publicToken: o.publicToken, total: payment.amount, email: o.email, name: o.name, expiresAt: o.expiresAt },
    { baseUrl, paymentId },
  );
  if (start.type !== "instructions" && start.externalId) {
    await db.payment.update({ where: { id: paymentId }, data: { externalId: start.externalId } });
  }
  return start;
}

/** Máximo de intentos de pago por pedido (evita abusos del botón "Pagar"). */
export const MAX_PAYMENT_ATTEMPTS = 10;
