"use client";

import { createContext, useContext } from "react";

export type Role = "factory_admin" | "energy_manager" | "merchandiser" | "auditor";
export type FactoryInfo = { id: string; name: string; timezone: string; role: Role };

const Ctx = createContext<FactoryInfo | null>(null);

export function FactoryProvider({ value, children }: { value: FactoryInfo; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFactory() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useFactory outside a factory page");
  const energy = v.role === "factory_admin" || v.role === "energy_manager";
  return { ...v, isAdmin: v.role === "factory_admin", canEnergy: energy, canOrders: v.role !== "energy_manager" };
}
