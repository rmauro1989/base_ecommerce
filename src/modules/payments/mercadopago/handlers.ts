import "server-only";
import { db } from "@/lib/db";
import { MercadoPagoError } from "./api";
import { returnOutcome, verifyWebhookSignature } from "./logic";
import { syncMercadoPagoOrder } from "./sync";

/**
 * El cliente vuelve desde Mercado Pago. Los parámetros de la URL no se creen:
 * se consulta la orden a la API y se aplica antes de mostrar el pedido.
 * Devuelve la URL a la que redirigir.
 */
export async function handleMercadoPagoReturn(req: Request, base: string): Promise<string> {
  const paymentId = new URL(req.url).searchParams.get("p") ?? "";
  if (!/^[a-z0-9]{10,40}$/.test(paymentId)) return `${base}/`;
  const payment = await db.payment.findUnique({ where: { id: paymentId }, include: { order: { select: { publicToken: true } } } });
  if (!payment) return `${base}/`;

  let outcome = returnOutcome(payment.status);
  if (payment.externalId && payment.provider === "MERCADOPAGO") {
    try {
      const r = await syncMercadoPagoOrder(payment.externalId, { baseUrl: base });
      if (r) outcome = returnOutcome(r.status);
    } catch (e) {
      // Si la API no responde, el webhook lo confirmará después
      console.error("[mercadopago] retorno sin confirmar", e);
      outcome = "pendiente";
    }
  }
  return `${base}/pedido/${payment.order.publicToken}?nuevo=1&pago=${outcome}`;
}

/**
 * Notificaciones de Mercado Pago (evento "Order"). Se valida la firma
 * x-signature con MERCADOPAGO_WEBHOOK_SECRET y, en todo caso, el estado se
 * toma consultando la orden a la API (nunca del cuerpo del aviso).
 */
export async function handleMercadoPagoWebhook(req: Request): Promise<Response> {
  const url = new URL(req.url);
  let body: { type?: string; data?: { id?: string } } = {};
  try {
    body = await req.json();
  } catch {
    /* cuerpo vacío o no JSON */
  }
  const dataId = url.searchParams.get("data.id") ?? body.data?.id ?? null;
  const type = url.searchParams.get("type") ?? body.type ?? null;

  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
  if (secret) {
    const ok = verifyWebhookSignature({ xSignature: req.headers.get("x-signature"), xRequestId: req.headers.get("x-request-id"), dataId, secret });
    if (!ok) return new Response("firma inválida", { status: 401 });
  }

  // Solo nos interesan las órdenes; el resto se confirma para que no reintente
  if (type !== "order" || !dataId || !/^[A-Za-z0-9_-]{6,64}$/.test(dataId)) return new Response(null, { status: 200 });

  try {
    await syncMercadoPagoOrder(dataId);
  } catch (e) {
    // Orden inexistente para esta cuenta (ej. "Simular notificación" con un id inventado): no reintentar
    if (e instanceof MercadoPagoError && e.status === 404) return new Response(null, { status: 200 });
    // 500 → Mercado Pago reintenta más tarde
    console.error("[mercadopago] webhook", dataId, e);
    return new Response("error", { status: 500 });
  }
  return new Response(null, { status: 200 });
}
