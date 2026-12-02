/**
 * Couriers (puro, sin dependencias de servidor).
 *
 * Hoy el despacho es "manual asistido": se emite la orden en el portal del
 * courier y aquí se registra el N° de seguimiento, que llega al cliente por
 * correo con el link directo. Cuando haya contrato con API, el courier gana un
 * adaptador en `./adapters` (cotizar, emitir etiqueta, consultar estado) sin
 * cambiar los datos del pedido.
 */

export type CarrierId = "bluexpress" | "other";

export type Carrier = {
  id: CarrierId;
  name: string;
  /** Normaliza lo que se pegó (espacios, guiones) */
  normalize: (raw: string) => string;
  /** null si es válido; si no, el mensaje de error */
  validate: (n: string) => string | null;
  /** Link público de seguimiento (null si el courier no tiene uno conocido) */
  trackingUrl: (n: string) => string | null;
};

const trimmed = (raw: string) => raw.trim().replace(/\s+/g, " ");

export const CARRIERS: Record<CarrierId, Carrier> = {
  bluexpress: {
    id: "bluexpress",
    name: "Blue Express",
    normalize: (raw) => raw.replace(/[\s.-]/g, ""),
    // Mismo formato que valida blue.cl/seguimiento: N° de OS de 8 a 10 dígitos
    validate: (n) => (/^\d{8,10}$/.test(n) ? null : "El N° de seguimiento de Blue Express tiene entre 8 y 10 dígitos."),
    trackingUrl: (n) => `https://www.blue.cl/seguimiento/?n_seguimiento=${encodeURIComponent(n)}`,
  },
  other: {
    id: "other",
    name: "Otro courier",
    normalize: trimmed,
    validate: (n) => (n.length >= 3 && n.length <= 60 ? null : "Ingresa un N° de seguimiento válido."),
    trackingUrl: () => null,
  },
};

export const CARRIER_IDS = Object.keys(CARRIERS) as CarrierId[];
export const DEFAULT_CARRIER: CarrierId = "bluexpress";

export function getCarrier(id: string | null | undefined): Carrier | null {
  return id && id in CARRIERS ? CARRIERS[id as CarrierId] : null;
}

export type TrackingInfo = { carrierName: string; number: string; url: string | null };

/** Datos de seguimiento listos para mostrar; null si el pedido no tiene. */
export function trackingInfo(order: { carrier: string | null; trackingNumber: string | null; carrierName?: string | null }): TrackingInfo | null {
  if (!order.trackingNumber) return null;
  const c = getCarrier(order.carrier);
  return {
    carrierName: order.carrierName || c?.name || "Courier",
    number: order.trackingNumber,
    url: c?.trackingUrl(order.trackingNumber) ?? null,
  };
}

/** Valida y normaliza un N° de seguimiento para un courier. */
export function parseTracking(carrierId: string, raw: string): { ok: true; carrier: CarrierId; number: string } | { ok: false; message: string } {
  const c = getCarrier(carrierId);
  if (!c) return { ok: false, message: "Elige un courier." };
  const number = c.normalize(raw);
  const err = c.validate(number);
  return err ? { ok: false, message: err } : { ok: true, carrier: c.id, number };
}
