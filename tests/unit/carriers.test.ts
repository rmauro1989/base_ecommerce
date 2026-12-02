import { describe, expect, it } from "vitest";
import { orderStatusEmail } from "@/modules/email/templates";
import { parseTracking, trackingInfo } from "@/modules/shipping/carriers";
import { themePresets } from "../../theme.config";

describe("couriers", () => {
  it("Blue Express: limpia espacios/guiones y exige 8 a 10 dígitos", () => {
    expect(parseTracking("bluexpress", " 1234-5678 90 ")).toEqual({ ok: true, carrier: "bluexpress", number: "1234567890" });
    expect(parseTracking("bluexpress", "1234567")).toMatchObject({ ok: false });
    expect(parseTracking("bluexpress", "12345678901")).toMatchObject({ ok: false });
    expect(parseTracking("bluexpress", "ABC12345")).toMatchObject({ ok: false });
  });

  it("otro courier acepta texto libre y un courier desconocido se rechaza", () => {
    expect(parseTracking("other", "  ST 998-A ")).toEqual({ ok: true, carrier: "other", number: "ST 998-A" });
    expect(parseTracking("dhl", "123")).toMatchObject({ ok: false, message: "Elige un courier." });
  });

  it("arma el link público de seguimiento", () => {
    expect(trackingInfo({ carrier: "bluexpress", carrierName: null, trackingNumber: "12345678" })).toEqual({
      carrierName: "Blue Express",
      number: "12345678",
      url: "https://www.blue.cl/seguimiento/?n_seguimiento=12345678",
    });
    expect(trackingInfo({ carrier: "other", carrierName: "Starken", trackingNumber: "X1" })).toEqual({ carrierName: "Starken", number: "X1", url: null });
    expect(trackingInfo({ carrier: null, carrierName: null, trackingNumber: null })).toBeNull();
  });

  it("el correo de despacho incluye el N° y el link", () => {
    const theme = Object.values(themePresets)[0].tokens;
    const mail = orderStatusEmail({
      storeName: "Tienda",
      theme,
      orderNumber: 7,
      name: "Ana Pérez",
      statusLabel: "Despachado",
      orderUrl: "https://t.cl/pedido/x",
      tracking: trackingInfo({ carrier: "bluexpress", carrierName: null, trackingNumber: "12345678" }),
    });
    expect(mail.html).toContain("12345678");
    expect(mail.html).toContain("https://www.blue.cl/seguimiento/?n_seguimiento=12345678");
    expect(mail.text).toContain("Seguimiento Blue Express: 12345678");
  });
});
