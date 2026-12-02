import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedDatabase } from "../../prisma/seed-lib";
import { db } from "@/lib/db";
import { placeOrder, releaseExpiredOrders } from "@/modules/checkout/service";
import type { CheckoutInput } from "@/modules/checkout/schemas";
import { changeOrderStatus } from "@/modules/orders/service";
import { handleMercadoPagoReturn, handleMercadoPagoWebhook } from "@/modules/payments/mercadopago/handlers";
import { cancelPendingMercadoPago, refreshPendingMercadoPago, refundMercadoPagoPayments } from "@/modules/payments/mercadopago/sync";
import { startPayment } from "@/modules/payments/start";
import { truncateAll } from "../helpers/db";

// Los correos no se prueban aquí (usan la caché de Next)
const notify = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/modules/orders/notify", () => ({ notifyOrderStatus: notify }));

const SECRET = "clave-webhook";
const BASE = "https://tienda.test";

/** Mercado Pago falso: guarda las órdenes en memoria y responde como la API. */
type FakeOrder = { id: string; status: string; status_detail: string; external_reference: string; total_amount: string; currency: string; checkout_url: string; transactions?: unknown };
const mp = new Map<string, FakeOrder>();
const calls: { method: string; path: string; body: unknown; idem: string | null }[] = [];
let seq = 0;

function fakeFetch(input: string | URL, init?: RequestInit) {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const idem = new Headers(init?.headers).get("X-Idempotency-Key");
  calls.push({ method, path: url.pathname, body, idem });
  if (new Headers(init?.headers).get("Authorization") !== "Bearer TEST-1234-abcd") return Response.json({ message: "unauthorized" }, { status: 401 });

  if (method === "POST" && url.pathname === "/v1/orders") {
    // Misma clave de idempotencia → misma orden
    const existing = [...mp.values()].find((o) => o.external_reference === body.external_reference && calls.filter((c) => c.idem === idem).length > 1);
    if (existing) return Response.json(existing, { status: 201 });
    const id = `ORDTST${String(++seq).padStart(4, "0")}`;
    const o: FakeOrder = {
      id,
      status: "created",
      status_detail: "created",
      external_reference: body.external_reference,
      total_amount: body.total_amount,
      currency: "CLP",
      checkout_url: `https://www.mercadopago.cl/checkout/v1/redirect?order_id=${id}`,
    };
    mp.set(id, o);
    return Response.json(o, { status: 201 });
  }
  const m = url.pathname.match(/^\/v1\/orders\/([^/]+)(\/(cancel|refund))?$/);
  const o = m ? mp.get(decodeURIComponent(m[1])) : undefined;
  if (!o) return Response.json({ message: "order not found" }, { status: 404 });
  if (method === "GET") return Response.json(o);
  if (m![3] === "cancel") {
    if (o.status !== "created") return Response.json({ message: "cannot cancel" }, { status: 409 });
    Object.assign(o, { status: "canceled", status_detail: "canceled" });
    return Response.json(o);
  }
  if (m![3] === "refund") {
    if (o.status !== "processed") return Response.json({ message: "cannot refund" }, { status: 409 });
    Object.assign(o, { status: "refunded", status_detail: "refunded" });
    return Response.json(o, { status: 201 });
  }
  return Response.json({ message: "?" }, { status: 400 });
}

/** El cliente paga en Mercado Pago */
function pay(id: string, outcome: "processed" | "failed" = "processed") {
  const o = mp.get(id)!;
  Object.assign(o, {
    status: outcome,
    status_detail: outcome === "processed" ? "accredited" : "rejected_by_issuer",
    total_paid_amount: outcome === "processed" ? o.total_amount : "0",
    transactions: { payments: [{ id: "PAY01", status: outcome, amount: o.total_amount, payment_method: { id: "visa", type: "credit_card", installments: 3 } }] },
  });
}

function webhook(dataId: string, opts: { secret?: string } = {}) {
  const ts = String(Date.now());
  const requestId = randomBytes(8).toString("hex");
  const v1 = createHmac("sha256", opts.secret ?? SECRET).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest("hex");
  return handleMercadoPagoWebhook(
    new Request(`${BASE}/api/pagos/mercadopago/webhook?data.id=${dataId}&type=order`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": requestId },
      body: JSON.stringify({ action: "order.processed", type: "order", data: { id: dataId } }),
    }),
  );
}

const input = {
  email: "cliente@test.cl",
  name: "Cliente de Prueba",
  phone: "+56 9 1234 5678",
  fulfillment: "SHIPPING",
  region: "Metropolitana de Santiago",
  comuna: "Ñuñoa",
  street: "Irarrázaval",
  number: "1234",
  paymentProvider: "MERCADOPAGO",
} as CheckoutInput;

async function checkout(qty = 2) {
  const v = await db.productVariant.findUniqueOrThrow({ where: { sku: "DIS1P16C" } });
  const token = randomBytes(24).toString("hex");
  await db.cart.create({ data: { token, items: { create: [{ variantId: v.id, quantity: qty }] } } });
  const placed = await placeOrder(input, { cartToken: token });
  const start = await startPayment(placed.paymentId, BASE);
  const payment = await db.payment.findUniqueOrThrow({ where: { id: placed.paymentId } });
  return { placed, start, payment, mpId: payment.externalId! };
}
const stock = async () => Number((await db.productVariant.findUniqueOrThrow({ where: { sku: "DIS1P16C" } })).stock);
const orderOf = (id: string) => db.order.findUniqueOrThrow({ where: { id }, include: { payments: { orderBy: { createdAt: "asc" } }, events: true, notes: true } });

describe("Mercado Pago (Checkout Pro, API de Órdenes)", () => {
  beforeAll(() => {
    Object.assign(process.env, { MERCADOPAGO_ACCESS_TOKEN: "TEST-1234-abcd", MERCADOPAGO_WEBHOOK_SECRET: SECRET });
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
  });
  beforeEach(async () => {
    mp.clear();
    calls.length = 0;
    notify.mockClear();
    await truncateAll(db);
    await seedDatabase(db, () => {});
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    await db.$disconnect();
  });

  it("crea la orden en Mercado Pago con el total, la referencia y el vencimiento de la reserva", async () => {
    const { placed, start, mpId } = await checkout();
    expect(start).toEqual({ type: "redirect", url: `https://www.mercadopago.cl/checkout/v1/redirect?order_id=${mpId}`, externalId: mpId });
    const create = calls.find((c) => c.path === "/v1/orders")!;
    expect(create.idem).toBe(`order-${placed.paymentId}`);
    expect(create.body).toMatchObject({
      total_amount: String(placed.total),
      external_reference: placed.paymentId,
      payer: { email: "cliente@test.cl" },
      config: { online: { success_url: `${BASE}/api/pagos/mercadopago/retorno?p=${placed.paymentId}` } },
    });
    expect((create.body as { expiration_time: string }).expiration_time).toMatch(/^PT(59|60)M$/);
  });

  it("pago aprobado por webhook: pedido pagado una sola vez aunque el aviso se repita", async () => {
    const before = await stock();
    const { placed, mpId } = await checkout();
    pay(mpId);
    const [r1, r2] = await Promise.all([webhook(mpId), webhook(mpId)]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect((await webhook(mpId)).status).toBe(200);

    const o = await orderOf(placed.id);
    expect(o.status).toBe("PAID");
    expect(o.payments.map((p) => p.status)).toEqual(["AUTHORIZED"]);
    expect(o.events.filter((e) => e.to === "PAID")).toHaveLength(1);
    expect(o.events.find((e) => e.to === "PAID")?.comment).toBe("Pago aprobado en Mercado Pago (credit_card, 3 cuotas)");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await stock()).toBe(before - 2);
    expect((o.payments[0].raw as { payments: { method: string }[] }).payments[0].method).toBe("visa");
  });

  it("rechaza webhooks con firma inválida y no cree en el cuerpo del aviso", async () => {
    const { placed, mpId } = await checkout();
    expect((await webhook(mpId, { secret: "otra" })).status).toBe(401);
    // Firma válida pero la orden sigue sin pagar en Mercado Pago: nada cambia
    expect((await webhook(mpId)).status).toBe(200);
    expect((await orderOf(placed.id)).status).toBe("PENDING_PAYMENT");
    // Aviso de una orden que no existe (ej. simulación del panel): se confirma sin reintentos
    expect((await webhook("ORDTST9999")).status).toBe(200);
  });

  it("retorno: consulta la orden y lleva al pedido con el resultado", async () => {
    const { placed, mpId } = await checkout();
    const back = (q = "") => handleMercadoPagoReturn(new Request(`${BASE}/api/pagos/mercadopago/retorno?p=${placed.paymentId}${q}`), BASE);
    expect(await back("&status=approved")).toBe(`${BASE}/pedido/${placed.publicToken}?nuevo=1&pago=pendiente`); // la URL miente: aún no paga
    pay(mpId);
    expect(await back()).toBe(`${BASE}/pedido/${placed.publicToken}?nuevo=1&pago=aprobado`);
    expect((await orderOf(placed.id)).status).toBe("PAID");
    expect(await handleMercadoPagoReturn(new Request(`${BASE}/api/pagos/mercadopago/retorno?p=../../x`), BASE)).toBe(`${BASE}/`);
  });

  it("pago rechazado: el pedido sigue pendiente y se puede pagar con un nuevo intento", async () => {
    const { placed, mpId } = await checkout();
    pay(mpId, "failed");
    await webhook(mpId);
    let o = await orderOf(placed.id);
    expect(o.status).toBe("PENDING_PAYMENT");
    expect(o.payments.map((p) => p.status)).toEqual(["FAILED"]);

    // Reintento: nuevo Payment y nueva orden en Mercado Pago
    const retry = await db.payment.create({ data: { orderId: placed.id, provider: "MERCADOPAGO", amount: placed.total } });
    const start = await startPayment(retry.id, BASE);
    const second = (await db.payment.findUniqueOrThrow({ where: { id: retry.id } })).externalId!;
    expect(second).not.toBe(mpId);
    expect(start).toMatchObject({ type: "redirect" });
    pay(second);
    await webhook(second);
    o = await orderOf(placed.id);
    expect(o.status).toBe("PAID");
    expect(o.payments.map((p) => p.status)).toEqual(["FAILED", "AUTHORIZED"]);
  });

  it("si el aviso no llega, la página del pedido consulta a Mercado Pago", async () => {
    const { placed, mpId } = await checkout();
    pay(mpId);
    await refreshPendingMercadoPago(placed.id, 0);
    expect((await orderOf(placed.id)).status).toBe("PAID");
  });

  it("monto distinto: no se marca pagado y queda una nota interna", async () => {
    const { placed, mpId } = await checkout();
    pay(mpId);
    mp.get(mpId)!.total_amount = "1";
    await webhook(mpId);
    const o = await orderOf(placed.id);
    expect(o.status).toBe("PENDING_PAYMENT");
    expect(o.notes[0]).toMatchObject({ internal: true });
    expect(o.notes[0].body).toMatch(/monto no coincide/);
  });

  it("pago después de vencida la reserva: el pedido sigue cancelado y se avisa al admin", async () => {
    const { placed, mpId } = await checkout();
    await releaseExpiredOrders(new Date(Date.now() + 2 * 60 * 60_000));
    pay(mpId);
    await webhook(mpId);
    const o = await orderOf(placed.id);
    expect(o.status).toBe("CANCELLED");
    expect(o.payments[0].status).toBe("AUTHORIZED");
    expect(o.notes.some((n) => n.internal && /después de que el pedido se canceló/.test(n.body))).toBe(true);
  });

  it("reembolso desde el admin devuelve el dinero en Mercado Pago y el aviso posterior no duplica nada", async () => {
    const before = await stock();
    const { placed, mpId } = await checkout();
    pay(mpId);
    await webhook(mpId);

    expect(await refundMercadoPagoPayments(placed.id)).toBe(1);
    expect(calls.find((c) => c.path.endsWith("/refund"))?.idem).toMatch(/^refund-/);
    await changeOrderStatus({ orderId: placed.id, to: "REFUNDED" });
    await webhook(mpId); // Mercado Pago avisa el reembolso
    const o = await orderOf(placed.id);
    expect(o.status).toBe("REFUNDED");
    expect(o.payments[0].status).toBe("REFUNDED");
    expect(o.events.filter((e) => e.to === "REFUNDED")).toHaveLength(1);
    expect(await stock()).toBe(before); // no se había despachado: vuelve al stock
  });

  it("reembolso hecho en el panel de Mercado Pago también se refleja en el pedido", async () => {
    const { placed, mpId } = await checkout();
    pay(mpId);
    await webhook(mpId);
    Object.assign(mp.get(mpId)!, { status: "refunded" });
    await webhook(mpId);
    expect((await orderOf(placed.id)).status).toBe("REFUNDED");
  });

  it("cancelar el pedido anula la orden aún abierta en Mercado Pago", async () => {
    const { placed, mpId } = await checkout();
    await changeOrderStatus({ orderId: placed.id, to: "CANCELLED" });
    await cancelPendingMercadoPago(placed.id);
    expect(mp.get(mpId)!.status).toBe("canceled");
  });
});
