import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ButtonLink } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { db } from "@/lib/db";
import { formatCLP } from "@/lib/money";
import { BANK_LABELS } from "@/modules/orders/labels";
import { OrderDetail } from "@/modules/orders/order-detail";
import { retryPaymentAction } from "@/modules/payments/actions";
import { refreshPendingMercadoPago } from "@/modules/payments/mercadopago/sync";
import { getProvider } from "@/modules/payments/registry";

export const metadata: Metadata = { title: "Tu pedido", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ nuevo?: string; pago?: string }> };

export default async function OrderPage({ params, searchParams }: Props) {
  await connection();
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) notFound();
  const find = () => db.order.findUnique({ where: { publicToken: token }, include: { items: true, notes: { where: { internal: false }, orderBy: { createdAt: "desc" } } } });
  let order = await find();
  if (!order) notFound();
  if (order.status === "PENDING_PAYMENT" && order.paymentProvider === "MERCADOPAGO") {
    // Respaldo por si el aviso (webhook) de Mercado Pago no ha llegado
    await refreshPendingMercadoPago(order.id).catch((e) => console.error("[mercadopago]", e));
    order = (await find())!;
  }
  const sp = await searchParams;
  const [method, settings] = await Promise.all([
    db.paymentMethodSetting.findUnique({ where: { provider: order.paymentProvider } }),
    db.storeSettings.findUnique({ where: { id: 1 } }),
  ]);
  const bank = (settings?.bankTransferInfo ?? null) as Record<string, string> | null;
  const awaitingTransfer = order.status === "PENDING_PAYMENT" && order.paymentProvider === "MANUAL_TRANSFER";
  const paymentFailed = sp.pago === "rechazado" || sp.pago === "cancelado" || sp.pago === "error";
  const pending = order.status === "PENDING_PAYMENT";
  const onlinePayable =
    pending && order.paymentProvider !== "MANUAL_TRANSFER" && Boolean(getProvider(order.paymentProvider)?.isConfigured()) && (!order.expiresAt || order.expiresAt > new Date());
  const deadline = order.expiresAt?.toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short", timeZone: "America/Santiago" });

  return (
    <Container className="max-w-3xl py-10">
      {sp.nuevo && !paymentFailed ? (
        <div className="mb-6">
          <h1 className="text-3xl font-bold">¡Gracias por tu compra!</h1>
          <p className="mt-2 text-muted">Te enviamos la confirmación a {order.email}. Guarda este enlace para revisar el estado de tu pedido.</p>
        </div>
      ) : (
        <h1 className="mb-6 text-3xl font-bold">Pedido #{order.number}</h1>
      )}

      {paymentFailed && pending ? (
        <div role="alert" className="mb-6 rounded-lg border border-danger bg-surface p-4">
          <p className="font-semibold text-danger">{sp.pago === "error" ? "No pudimos conectar con el medio de pago." : "El pago no se completó."}</p>
          <p className="mt-1 text-sm text-muted">Tu pedido quedó pendiente y tus productos siguen reservados. Puedes intentarlo nuevamente o escribirnos para ayudarte.</p>
        </div>
      ) : null}

      {sp.pago === "limite" && pending ? (
        <div role="alert" className="mb-6 rounded-lg border border-danger bg-surface p-4">
          <p className="font-semibold text-danger">Alcanzaste el máximo de intentos de pago para este pedido.</p>
          <p className="mt-1 text-sm text-muted">Escríbenos y te ayudamos a completarlo.</p>
        </div>
      ) : null}

      {sp.pago === "pendiente" && pending ? (
        <div role="status" className="mb-6 rounded-lg border border-accent bg-accent-soft p-4">
          <p className="font-semibold">Estamos esperando la confirmación de tu pago.</p>
          <p className="mt-1 text-sm text-muted">Puede tardar unos minutos. Te avisaremos por correo cuando se confirme; también puedes recargar esta página.</p>
        </div>
      ) : null}

      {order.status === "PAID" && sp.pago === "aprobado" ? (
        <div role="status" className="mb-6 rounded-lg border border-success bg-surface p-4">
          <p className="font-semibold text-success">¡Pago confirmado!</p>
          <p className="mt-1 text-sm text-muted">Ya estamos preparando tu pedido.</p>
        </div>
      ) : null}

      {onlinePayable && sp.pago !== "pendiente" && sp.pago !== "limite" ? (
        <div className="mb-6 rounded-lg border-2 border-accent bg-accent-soft p-5">
          <p className="font-display text-lg font-bold">Paga {formatCLP(order.total)} para confirmar tu pedido</p>
          {deadline ? <p className="mt-1 text-sm">Reservamos tus productos hasta el {deadline}</p> : null}
          <form action={retryPaymentAction} className="mt-3">
            <input type="hidden" name="token" value={order.publicToken} />
            <button type="submit" className="rounded-md bg-primary px-5 py-2.5 font-semibold text-on-primary hover:opacity-90">
              Pagar con {method?.displayName ?? "Mercado Pago"}
            </button>
          </form>
        </div>
      ) : null}

      {awaitingTransfer ? (
        <div className="mb-6 rounded-lg border-2 border-accent bg-accent-soft p-5">
          <p className="font-display text-lg font-bold">Transfiere {formatCLP(order.total)} para confirmar tu pedido</p>
          {method?.instructions ? <p className="mt-1 text-sm">{method.instructions}</p> : null}
          {bank ? (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {Object.entries(bank)
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{BANK_LABELS[k] ?? k}</dt>
                    <dd className="font-mono">{v}</dd>
                  </div>
                ))}
              <dt className="text-muted">Asunto</dt>
              <dd className="font-mono">Pedido #{order.number}</dd>
            </dl>
          ) : null}
        </div>
      ) : null}

      {order.notes.length ? (
        <div className="mb-6 rounded-lg border border-border bg-surface p-4">
          <p className="font-semibold">Mensajes de la tienda</p>
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            {order.notes.map((n) => (
              <li key={n.id} className="whitespace-pre-line">
                {n.body}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <OrderDetail order={order} paymentLabel={method?.displayName ?? order.paymentProvider} pickupAddress={settings?.pickupAddress} />

      <div className="mt-8 text-center">
        <ButtonLink href="/productos" variant="outline">
          Seguir comprando
        </ButtonLink>
      </div>
    </Container>
  );
}
