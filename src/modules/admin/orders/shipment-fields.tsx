"use client";

import { useState } from "react";
import { Input, Select } from "@/components/ui/field";
import { FormField } from "@/modules/admin/ui/action-form";
import { CARRIERS, CARRIER_IDS, DEFAULT_CARRIER, type CarrierId } from "@/modules/shipping/carriers";

/** Courier + N° de seguimiento (+ nombre si es "otro courier"). */
export function ShipmentFields({ defaults }: { defaults?: { carrier?: string | null; carrierName?: string | null; trackingNumber?: string | null } }) {
  const [carrier, setCarrier] = useState<CarrierId>((defaults?.carrier as CarrierId) in CARRIERS ? (defaults!.carrier as CarrierId) : DEFAULT_CARRIER);
  return (
    <>
      <FormField name="carrier" label="Courier">
        <Select id="carrier" name="carrier" value={carrier} onChange={(e) => setCarrier(e.target.value as CarrierId)}>
          {CARRIER_IDS.map((id) => (
            <option key={id} value={id}>
              {CARRIERS[id].name}
            </option>
          ))}
        </Select>
      </FormField>
      {carrier === "other" ? (
        <FormField name="carrierName" label="Nombre del courier">
          <Input id="carrierName" name="carrierName" maxLength={60} placeholder="Ej: Starken" defaultValue={defaults?.carrierName ?? ""} />
        </FormField>
      ) : null}
      <FormField
        name="trackingNumber"
        label="N° de seguimiento"
        hint={carrier === "bluexpress" ? "El N° de OS que entrega Blue Express (8 a 10 dígitos). El cliente recibe el link de seguimiento." : "Se muestra al cliente en el correo y en su pedido."}
      >
        <Input id="trackingNumber" name="trackingNumber" inputMode={carrier === "bluexpress" ? "numeric" : undefined} autoComplete="off" defaultValue={defaults?.trackingNumber ?? ""} />
      </FormField>
    </>
  );
}

/** Selector de nuevo estado; al elegir "Despachado" muestra los datos del courier. */
export function StatusFields({ options, withShipment }: { options: { value: string; label: string }[]; withShipment: boolean }) {
  const [to, setTo] = useState(options[0]?.value ?? "");
  return (
    <>
      <FormField name="to" label="Nuevo estado">
        <Select id="to" name="to" value={to} onChange={(e) => setTo(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      {withShipment && to === "SHIPPED" ? <ShipmentFields /> : null}
    </>
  );
}
