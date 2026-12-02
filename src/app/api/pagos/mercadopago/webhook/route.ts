import { connection } from "next/server";
import { handleMercadoPagoWebhook } from "@/modules/payments/mercadopago/handlers";

/** Webhook de Mercado Pago (evento "Order"). Registrar esta URL en la aplicación. */
export async function POST(req: Request) {
  await connection();
  return handleMercadoPagoWebhook(req);
}
