"use client";

import { createContext, useContext } from "react";

export type Role = "factory_admin" | "energy_manager" | "merchandiser" | "auditor" | "compliance_officer";
// role: the main role; extraRoles: roles held alongside it (e.g. compliance_officer)
export type FactoryInfo = { id: string; name: string; timezone: string; role: Role; extraRoles?: Role[] };

const Ctx = createContext<FactoryInfo | null>(null);

export function FactoryProvider({ value, children }: { value: FactoryInfo; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFactory() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useFactory outside a factory page");
  const has = (r: Role) => v.role === r || (v.extraRoles ?? []).includes(r);
  const energy = has("factory_admin") || has("energy_manager");
  return {
    ...v,
    has,
    isAdmin: has("factory_admin"),
    canEnergy: energy,
    canOrders: has("factory_admin") || has("merchandiser") || has("auditor") || has("compliance_officer"),
    canSubmit: has("factory_admin") || has("merchandiser"),
    isCompliance: has("compliance_officer"),
    canAudit: has("factory_admin") || has("auditor") || has("compliance_officer"),
  };
}
