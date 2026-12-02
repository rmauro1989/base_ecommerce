"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getBaseUrl } from "@/lib/url";
import { getProvider } from "./registry";
import { MAX_PAYMENT_ATTEMPTS, startPayment } from "./start";

/** "Pagar ahora" desde la página del pedido: nuevo intento con la pasarela del pedido. */
export async function retryPaymentAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) redirect("/");
  const order = await db.order.findUnique({ where: { publicToken: token }, include: { _count: { select: { payments: true } } } });
  if (!order) redirect("/");
  const back = `/pedido/${order.publicToken}`;
  const provider = getProvider(order.paymentProvider);
  const payable =
    order.status === "PENDING_PAYMENT" && provider?.isConfigured() && order.paymentProvider !== "MANUAL_TRANSFER" && (!order.expiresAt || order.expiresAt > new Date());
  if (!payable) redirect(back);
  if (order._count.payments >= MAX_PAYMENT_ATTEMPTS) redirect(`${back}?pago=limite`);

  const payment = await db.payment.create({ data: { orderId: order.id, provider: order.paymentProvider, amount: order.total } });
  let url: string | null = null;
  try {
    const start = await startPayment(payment.id, await getBaseUrl());
    if (start.type === "redirect") url = start.url;
  } catch (e) {
    console.error("[pago] no se pudo reintentar", e);
    await db.payment.update({ where: { id: payment.id }, data: { status: "FAILED" } });
  }
  redirect(url ?? `${back}?pago=error`);
}
