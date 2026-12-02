import "server-only";
import { getBaseUrl } from "@/lib/url";
import { sendMail } from "@/modules/email/mailer";
import { orderStatusEmail } from "@/modules/email/templates";
import { trackingInfo } from "@/modules/shipping/carriers";
import { getActiveTheme, getStoreSettings } from "@/modules/theme/server";
import { ORDER_STATUS_LABEL } from "./labels";
import type { OrderStatus } from "@/generated/prisma/enums";

type OrderForNotice = {
  email: string;
  name: string;
  number: number;
  publicToken: string;
  carrier: string | null;
  carrierName: string | null;
  trackingNumber: string | null;
};

/** Correo al cliente con el nuevo estado del pedido (y el seguimiento si lo hay). */
export async function notifyOrderStatus(order: OrderForNotice, status: OrderStatus, note?: string | null, baseUrl?: string) {
  const [store, theme, base] = await Promise.all([getStoreSettings(), getActiveTheme(), baseUrl ?? getBaseUrl()]);
  const mail = orderStatusEmail({
    storeName: store.storeName,
    theme,
    orderNumber: order.number,
    name: order.name,
    statusLabel: ORDER_STATUS_LABEL[status],
    note,
    orderUrl: `${base}/pedido/${order.publicToken}`,
    tracking: trackingInfo(order),
  });
  await sendMail({ to: order.email, ...mail });
}
