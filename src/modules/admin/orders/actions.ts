"use server";

import { refresh, updateTag } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { getBaseUrl } from "@/lib/url";
import { CATALOG_TAG } from "@/modules/catalog/queries";
import { sendMail } from "@/modules/email/mailer";
import { orderStatusEmail } from "@/modules/email/templates";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { changeOrderStatus, OrderTransitionError, updateOrderTracking, type ShipmentInput } from "@/modules/orders/service";
import { parseTracking, trackingInfo } from "@/modules/shipping/carriers";
import { getActiveTheme, getStoreSettings } from "@/modules/theme/server";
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

async function notifyStatus(order: { email: string; name: string; number: number; publicToken: string; carrier: string | null; carrierName: string | null; trackingNumber: string | null }, statusLabel: string, note?: string | null) {
  const [store, theme, base] = await Promise.all([getStoreSettings(), getActiveTheme(), getBaseUrl()]);
  const mail = orderStatusEmail({
    storeName: store.storeName,
    theme,
    orderNumber: order.number,
    name: order.name,
    statusLabel,
    note,
    orderUrl: `${base}/pedido/${order.publicToken}`,
    tracking: trackingInfo(order),
  });
  await sendMail({ to: order.email, ...mail });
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
    const order = await changeOrderStatus({ orderId: parsed.data.orderId, to: parsed.data.to, adminUserId: admin.id, comment, shipment: s });
    updateTag(CATALOG_TAG); // el stock pudo cambiar
    if (parsed.data.notify) await notifyStatus(order, ORDER_STATUS_LABEL[parsed.data.to], parsed.data.comment);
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
    if (formData.get("notify") === "on") await notifyStatus(order, ORDER_STATUS_LABEL[order.status], "Actualizamos el seguimiento de tu envío.");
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
