"use server";

import { refresh, updateTag } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { CATALOG_TAG } from "@/modules/catalog/queries";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { changeOrderStatus, OrderTransitionError, updateOrderTracking, type ShipmentInput } from "@/modules/orders/service";
import { parseTracking, trackingInfo } from "@/modules/shipping/carriers";
import { notifyOrderStatus } from "@/modules/orders/notify";
import { cancelPendingMercadoPago, refundMercadoPagoPayments } from "@/modules/payments/mercadopago/sync";
import { adminGuard, failure, invalid, type ActionResult } from "../guard";

const statusSchema = z.object({
  orderId: z.string().min(1).max(40),
  to: z.enum(["PENDING_PAYMENT", "PAID", "PREPARING", "SHIPPED", "READY_FOR_PICKUP", "DELIVERED", "CANCELLED", "REFUNDED"]),
  comment: z.string().trim().max(500).optional(),
  notify: z.coerce.boolean().default(false),
});

/** Lee courier + N° de seguimiento del formulario (opcionales: sin número no hay seguimiento). */
function readShipment(formData: FormData): { ok: true; shipment: ShipmentInput | null } | { ok: false; message: string } {
  const raw = String(formData.get("trackingNumber") ?? "").trim();
  if (!raw) return { ok: true, shipment: null };
  const parsed = parseTracking(String(formData.get("carrier") ?? ""), raw);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const carrierName = String(formData.get("carrierName") ?? "").trim().slice(0, 60) || null;
  return { ok: true, shipment: { carrier: parsed.carrier, carrierName, trackingNumber: parsed.number } };
}

export async function changeStatusAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  try {
    const admin = await adminGuard();
    const parsed = statusSchema.safeParse({
      orderId: formData.get("orderId"),
      to: formData.get("to"),
      comment: formData.get("comment") || undefined,
      notify: formData.get("notify") === "on",
    });
    if (!parsed.success) return invalid(parsed.error);
    const ship = parsed.data.to === "SHIPPED" ? readShipment(formData) : { ok: true as const, shipment: null };
    if (!ship.ok) return { ok: false, message: ship.message, fieldErrors: { trackingNumber: ship.message } };
    const s = ship.shipment;
    const t = s ? trackingInfo({ carrier: s.carrier, carrierName: s.carrier === "other" ? s.carrierName : null, trackingNumber: s.trackingNumber }) : null;
    const trackComment = t ? `${t.carrierName} · N° ${t.number}` : null;
    const comment = [trackComment, parsed.data.comment].filter(Boolean).join(" — ") || undefined;
    if (parsed.data.to === "REFUNDED") {
      // Primero se devuelve el dinero; si Mercado Pago lo rechaza, el pedido no cambia
      try {
        await refundMercadoPagoPayments(parsed.data.orderId);
      } catch (e) {
        console.error("[mercadopago] reembolso", e);
        return { ok: false, message: `Mercado Pago no aceptó el reembolso (${e instanceof Error ? e.message : "error"}). El pedido no se modificó.` };
      }
    }
    const order = await changeOrderStatus({ orderId: parsed.data.orderId, to: parsed.data.to, adminUserId: admin.id, comment, shipment: s });
    if (parsed.data.to === "CANCELLED") await cancelPendingMercadoPago(order.id);
    updateTag(CATALOG_TAG); // el stock pudo cambiar
    if (parsed.data.notify) await notifyOrderStatus(order, parsed.data.to, parsed.data.comment);
    refresh();
    return { ok: true, message: `Estado cambiado a "${ORDER_STATUS_LABEL[parsed.data.to]}".` };
  } catch (e) {
    if (e instanceof OrderTransitionError) return { ok: false, message: e.message };
    return failure(e);
  }
}

export async function updateTrackingAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  try {
    const admin = await adminGuard();
    const orderId = z.string().min(1).max(40).safeParse(formData.get("orderId"));
    if (!orderId.success) return invalid(orderId.error);
    const ship = readShipment(formData);
    if (!ship.ok) return { ok: false, message: ship.message, fieldErrors: { trackingNumber: ship.message } };
    if (!ship.shipment) return { ok: false, message: "Ingresa el N° de seguimiento.", fieldErrors: { trackingNumber: "Ingresa el N° de seguimiento." } };
    const order = await updateOrderTracking({ orderId: orderId.data, shipment: ship.shipment, adminUserId: admin.id });
    if (formData.get("notify") === "on") await notifyOrderStatus(order, order.status, "Actualizamos el seguimiento de tu envío.");
    refresh();
    return { ok: true, message: "Seguimiento guardado." };
  } catch (e) {
    if (e instanceof OrderTransitionError) return { ok: false, message: e.message };
    return failure(e);
  }
}

const noteSchema = z.object({
  orderId: z.string().min(1).max(40),
  body: z.string().trim().min(1, "Escribe la nota").max(2000),
  visible: z.coerce.boolean().default(false),
});

export async function addNoteAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  try {
    const admin = await adminGuard();
    const parsed = noteSchema.safeParse({ orderId: formData.get("orderId"), body: formData.get("body"), visible: formData.get("visible") === "on" });
    if (!parsed.success) return invalid(parsed.error);
    await db.orderNote.create({ data: { orderId: parsed.data.orderId, body: parsed.data.body, internal: !parsed.data.visible, authorId: admin.id } });
    refresh();
    return { ok: true, message: "Nota agregada." };
  } catch (e) {
    return failure(e);
  }
}
