import "server-only";
import { db } from "@/lib/db";
import { notifyOrderStatus } from "@/modules/orders/notify";
import { changeOrderStatus, OrderTransitionError } from "@/modules/orders/service";
import { canTransition } from "@/modules/orders/transitions";
import { formatCLP } from "@/lib/money";
import type { PaymentStatus } from "@/generated/prisma/enums";
import { cancelOrder, getOrder, refundOrder, type MpOrder } from "./api";
import { mapMpStatus, matchesPayment, rawSnapshot } from "./logic";

export type SyncResult = { orderToken: string; status: PaymentStatus } | null;

/** Consulta la orden en Mercado Pago (fuente de verdad) y la aplica. */
export async function syncMercadoPagoOrder(mpOrderId: string, opts: { baseUrl?: string } = {}): Promise<SyncResult> {
  return applyMercadoPagoOrder(await getOrder(mpOrderId), opts);
}

/**
 * Aplica el estado de una orden de Mercado Pago a nuestro pago y pedido.
 * Idempotente: se puede llamar varias veces (webhook + retorno + reintentos).
 */
export async function applyMercadoPagoOrder(mp: MpOrder, opts: { baseUrl?: string } = {}): Promise<SyncResult> {
  const payment =
    (await db.payment.findUnique({ where: { externalId: mp.id }, include: { order: true } })) ??
    (mp.external_reference ? await db.payment.findUnique({ where: { id: mp.external_reference }, include: { order: true } }) : null);
  if (!payment || payment.provider !== "MERCADOPAGO") {
    console.warn(`[mercadopago] orden ${mp.id} sin pago asociado`);
    return null;
  }
  const order = payment.order;

  const mismatch = matchesPayment(mp, payment);
  if (mismatch) {
    console.error(`[mercadopago] orden ${mp.id} rechazada: ${mismatch}`);
    await db.orderNote.create({ data: { orderId: order.id, internal: true, body: `⚠️ Mercado Pago informó la orden ${mp.id} pero ${mismatch}. No se aplicó. Revisa en el panel de Mercado Pago.` } });
    return { orderToken: order.publicToken, status: payment.status };
  }

  const reported = mapMpStatus(mp.status);
  // Un pago reembolsado no vuelve atrás, y uno resuelto no vuelve a "pendiente"
  const next: PaymentStatus = payment.status === "REFUNDED" ? "REFUNDED" : reported === "PENDING" && payment.status !== "PENDING" ? payment.status : reported;
  await db.payment.update({ where: { id: payment.id }, data: { status: next, externalId: mp.id, raw: rawSnapshot(mp) } });

  const tx = mp.transactions?.payments?.[0];
  const method = [tx?.payment_method?.type, tx?.payment_method?.installments && tx.payment_method.installments > 1 ? `${tx.payment_method.installments} cuotas` : null].filter(Boolean).join(", ");

  if (next === "AUTHORIZED") {
    if (order.status === "PENDING_PAYMENT") {
      // Otros intentos pendientes del mismo pedido quedan anulados
      await db.payment.updateMany({ where: { orderId: order.id, status: "PENDING", id: { not: payment.id } }, data: { status: "CANCELLED" } });
      try {
        const res = await changeOrderStatus({ orderId: order.id, to: "PAID", comment: `Pago aprobado en Mercado Pago${method ? ` (${method})` : ""}` });
        if (res.changed) notifyOrderStatus(res, "PAID", null, opts.baseUrl).catch((e) => console.error("[email]", e));
      } catch (e) {
        if (!(e instanceof OrderTransitionError)) throw e; // otro proceso lo aplicó primero
      }
    } else if (order.status === "CANCELLED" && payment.status !== "AUTHORIZED") {
      // La reserva venció (o se canceló) y el cliente igual alcanzó a pagar
      await db.orderNote.create({
        data: {
          orderId: order.id,
          internal: true,
          body: `⚠️ Mercado Pago aprobó un pago de ${formatCLP(payment.amount)} después de que el pedido se canceló y su stock se liberó. Revisa si puedes despacharlo o reembolsa desde el panel de Mercado Pago (orden ${mp.id}).`,
        },
      });
    }
  }

  if (next === "REFUNDED" && payment.status !== "REFUNDED" && canTransition(order.status, "REFUNDED")) {
    try {
      await changeOrderStatus({ orderId: order.id, to: "REFUNDED", comment: mp.status === "charged_back" ? "Contracargo en Mercado Pago" : "Reembolsado en Mercado Pago" });
    } catch (e) {
      if (!(e instanceof OrderTransitionError)) throw e;
    }
  }

  return { orderToken: order.publicToken, status: next };
}

/** Consulta en Mercado Pago los pagos pendientes de un pedido (respaldo si no llegó el webhook). */
export async function refreshPendingMercadoPago(orderId: string, minAgeMs = 20_000) {
  const pending = await db.payment.findMany({
    where: { orderId, provider: "MERCADOPAGO", status: "PENDING", externalId: { not: null }, updatedAt: { lte: new Date(Date.now() - minAgeMs) } },
    orderBy: { createdAt: "desc" },
    take: 3,
  });
  for (const p of pending) {
    try {
      await syncMercadoPagoOrder(p.externalId!);
    } catch (e) {
      console.error("[mercadopago] no se pudo consultar", p.externalId, e);
      await db.payment.update({ where: { id: p.id }, data: { updatedAt: new Date() } }); // no reintentar en cada visita
    }
  }
}

/** Reembolso total en Mercado Pago de los pagos aprobados del pedido (antes de marcarlo reembolsado). */
export async function refundMercadoPagoPayments(orderId: string) {
  const paid = await db.payment.findMany({ where: { orderId, provider: "MERCADOPAGO", status: "AUTHORIZED", externalId: { not: null } } });
  for (const p of paid) await refundOrder(p.externalId!, `refund-${p.id}`);
  return paid.length;
}

/** Anula en Mercado Pago las órdenes aún sin pagar (al cancelar el pedido). Mejor esfuerzo. */
export async function cancelPendingMercadoPago(orderId: string) {
  const pending = await db.payment.findMany({ where: { orderId, provider: "MERCADOPAGO", externalId: { not: null }, status: { in: ["PENDING", "CANCELLED"] } } });
  await Promise.all(
    pending.map((p) =>
      cancelOrder(p.externalId!, `cancel-${p.id}`).catch((e) => {
        // Ya pagada, vencida o cancelada: no hay nada que anular
        console.warn("[mercadopago] no se anuló", p.externalId, e instanceof Error ? e.message : e);
      }),
    ),
  );
}
