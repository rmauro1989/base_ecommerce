import "server-only";
import { db } from "@/lib/db";
import type { PaymentProvider } from "../provider";
import { createOrder, mpAccessToken } from "./api";
import { expirationFor } from "./logic";

/** Minutos de reserva de stock mientras el cliente paga (y vigencia de la orden en MP). */
export const MP_RESERVATION_MINUTES = 60;

export function mercadoPagoMode(): "test" | "production" {
  const forced = process.env.MERCADOPAGO_MODE?.trim();
  if (forced === "test" || forced === "production") return forced;
  return mpAccessToken()?.startsWith("TEST-") ? "test" : "production";
}

/**
 * Mercado Pago Checkout Pro vía API de Órdenes: se crea una orden, el cliente
 * paga en Mercado Pago y vuelve a /api/pagos/mercadopago/retorno. El estado
 * definitivo llega por webhook (/api/pagos/mercadopago/webhook) y siempre se
 * confirma consultando la orden a la API.
 */
export const mercadoPagoProvider: PaymentProvider = {
  id: "MERCADOPAGO",
  defaultLabel: "Mercado Pago",
  reservationMinutes: MP_RESERVATION_MINUTES,
  isConfigured: () => Boolean(mpAccessToken()),
  mode: mercadoPagoMode,
  async start(order, { baseUrl, paymentId }) {
    const store = await db.storeSettings.findUnique({ where: { id: 1 }, select: { storeName: true } });
    const storeName = store?.storeName ?? process.env.STORE_NAME ?? "Tienda";
    const mp = await createOrder(
      {
        externalReference: paymentId,
        totalAmount: order.total,
        title: `Pedido #${order.number} · ${storeName}`,
        payerEmail: order.email,
        expirationTime: expirationFor(order.expiresAt),
        returnUrl: `${baseUrl}/api/pagos/mercadopago/retorno?p=${encodeURIComponent(paymentId)}`,
      },
      // Un intento = un Payment: reintentar la misma llamada no duplica la orden
      `order-${paymentId}`,
    );
    if (!mp.checkout_url) throw new Error("Mercado Pago no devolvió checkout_url");
    return { type: "redirect", url: mp.checkout_url, externalId: mp.id };
  },
};
