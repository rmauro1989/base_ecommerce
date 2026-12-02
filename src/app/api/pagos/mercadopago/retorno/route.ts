import { connection } from "next/server";
import { getBaseUrl } from "@/lib/url";
import { handleMercadoPagoReturn } from "@/modules/payments/mercadopago/handlers";

/** Retorno del cliente desde Mercado Pago (success/failure/pending_url). */
export async function GET(req: Request) {
  await connection();
  return Response.redirect(await handleMercadoPagoReturn(req, await getBaseUrl()), 303);
}
