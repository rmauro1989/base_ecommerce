import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildOrderBody } from "@/modules/payments/mercadopago/api";
import { expirationFor, mapMpStatus, matchesPayment, returnOutcome, verifyWebhookSignature } from "@/modules/payments/mercadopago/logic";

const sign = (manifest: string, secret = "s3cr3t") => createHmac("sha256", secret).update(manifest).digest("hex");

describe("Mercado Pago: firma de webhooks", () => {
  it("valida el manifiesto de la documentación (data.id en minúsculas)", () => {
    const v1 = sign("id:ord01jq4s4ky8hwq6na5pxb65b3d3;request-id:2066ca19-c6f1;ts:1742505638683;");
    expect(
      verifyWebhookSignature({ xSignature: `ts=1742505638683,v1=${v1}`, xRequestId: "2066ca19-c6f1", dataId: "ORD01JQ4S4KY8HWQ6NA5PXB65B3D3", secret: "s3cr3t" }),
    ).toBe(true);
  });

  it("rechaza firmas alteradas, otra clave, otro id o cabecera ausente", () => {
    const v1 = sign("id:ord1;request-id:r1;ts:1;");
    const base = { xSignature: `ts=1,v1=${v1}`, xRequestId: "r1", dataId: "ORD1", secret: "s3cr3t" };
    expect(verifyWebhookSignature(base)).toBe(true);
    expect(verifyWebhookSignature({ ...base, secret: "otra" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, dataId: "ORD2" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: `ts=2,v1=${v1}` })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: null })).toBe(false);
    expect(verifyWebhookSignature({ ...base, xSignature: "ts=1" })).toBe(false);
  });

  it("omite del manifiesto las partes que no vienen", () => {
    const v1 = sign("ts:99;");
    expect(verifyWebhookSignature({ xSignature: ` ts=99 , v1=${v1} `, xRequestId: null, dataId: null, secret: "s3cr3t" })).toBe(true);
  });
});

describe("Mercado Pago: estados y validaciones", () => {
  it("mapea los estados de la orden", () => {
    expect(["created", "processing", "action_required"].map(mapMpStatus)).toEqual(["PENDING", "PENDING", "PENDING"]);
    expect(mapMpStatus("processed")).toBe("AUTHORIZED");
    expect(mapMpStatus("failed")).toBe("FAILED");
    expect(mapMpStatus("expired")).toBe("CANCELLED");
    expect(mapMpStatus("refunded")).toBe("REFUNDED");
    expect(mapMpStatus("charged_back")).toBe("REFUNDED");
    expect(returnOutcome("AUTHORIZED")).toBe("aprobado");
    expect(returnOutcome("FAILED")).toBe("rechazado");
    expect(returnOutcome("PENDING")).toBe("pendiente");
  });

  it("exige que referencia, monto y moneda coincidan", () => {
    const p = { id: "pay1", amount: 12990 };
    expect(matchesPayment({ id: "O", status: "processed", external_reference: "pay1", total_amount: "12990", currency: "CLP" }, p)).toBeNull();
    expect(matchesPayment({ id: "O", status: "processed", external_reference: "otro", total_amount: "12990" }, p)).toMatch(/referencia/);
    expect(matchesPayment({ id: "O", status: "processed", external_reference: "pay1", total_amount: "100" }, p)).toMatch(/monto/);
    expect(matchesPayment({ id: "O", status: "processed", external_reference: "pay1", total_amount: "12990", currency: "ARS" }, p)).toMatch(/moneda/);
  });

  it("la orden vence junto con la reserva de stock", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(expirationFor(new Date("2026-12-02T13:00:00Z"), now)).toBe("PT60M");
    expect(expirationFor(new Date("2026-12-02T12:01:00Z"), now)).toBe("PT5M");
    expect(expirationFor(null, now)).toBe("PT60M");
  });

  it("arma el cuerpo de la orden en CLP entero con URLs de retorno", () => {
    const body = buildOrderBody({ externalReference: "pay1", totalAmount: 15990, title: "Pedido #7 · Tienda", payerEmail: "a@b.cl", expirationTime: "PT60M", returnUrl: "https://t.cl/api/pagos/mercadopago/retorno?p=pay1" });
    expect(body).toMatchObject({
      type: "online",
      processing_mode: "manual",
      total_amount: "15990",
      external_reference: "pay1",
      expiration_time: "PT60M",
      payer: { email: "a@b.cl" },
      items: [{ title: "Pedido #7 · Tienda", unit_price: "15990", quantity: 1 }],
      config: { online: { success_url: "https://t.cl/api/pagos/mercadopago/retorno?p=pay1", auto_return: "all" } },
    });
  });
});
