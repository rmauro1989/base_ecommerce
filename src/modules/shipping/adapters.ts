/**
 * Contrato para integrar la API de un courier (cotizar, emitir, consultar).
 *
 * Aún no hay adaptadores: la API de Blue Express (emisión de OS, cotizador,
 * etiquetas) se entrega con el contrato de cuenta empresa. Al recibir el
 * manual, se implementa `CarrierAdapter` en `./adapters/bluexpress.ts`, se
 * registra en `ADAPTERS` y las credenciales van solo en variables de entorno.
 * Mientras tanto el flujo es manual: el N° de seguimiento se ingresa en el
 * admin al despachar (ver `./carriers.ts`).
 */
import type { CarrierId } from "./carriers";

export type ShipmentAddress = { street: string; number: string; apartment?: string | null; comuna: string; region: string; notes?: string | null };

export type QuoteRequest = { comunaDestino: string; weightKg: number; declaredValue: number };
export type Quote = { price: number; serviceName: string; estimatedDays?: string };

export type ShipmentRequest = {
  orderNumber: number;
  recipient: { name: string; phone: string; email: string; rut?: string | null };
  address: ShipmentAddress;
  pieces: number;
  weightKg: number;
  declaredValue: number;
};
export type CreatedShipment = { trackingNumber: string; labelPdf?: Uint8Array };

export type TrackingEvent = { at: Date; status: string; delivered: boolean };

export interface CarrierAdapter {
  carrier: CarrierId;
  quote?(req: QuoteRequest): Promise<Quote[]>;
  createShipment?(req: ShipmentRequest): Promise<CreatedShipment>;
  track?(trackingNumber: string): Promise<TrackingEvent[]>;
}

/** Adaptadores con API activa (vacío hasta tener contrato). */
export const ADAPTERS: Partial<Record<CarrierId, CarrierAdapter>> = {};

export function getAdapter(carrier: string | null | undefined): CarrierAdapter | null {
  return (carrier && ADAPTERS[carrier as CarrierId]) || null;
}
