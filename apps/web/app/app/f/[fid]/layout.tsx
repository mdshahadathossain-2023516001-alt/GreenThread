import { notFound } from "next/navigation";
import { FactoryProvider, type Role } from "@/components/app/FactoryContext";
import { FactoryNav } from "@/components/app/FactoryNav";
import { serverClient } from "@/lib/supabase-server";

export default async function FactoryLayout({ children, params }: { children: React.ReactNode; params: Promise<{ fid: string }> }) {
  const { fid } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(fid)) notFound();
  const supabase = await serverClient();
  const { data: auth } = await supabase.auth.getUser();
  const [{ data: factory }, { data: member }] = await Promise.all([
    supabase.from("factories").select("id, name, timezone").eq("id", fid).maybeSingle(),
    supabase.from("factory_members").select("role, extra_roles, valid_until").eq("factory_id", fid).eq("user_id", auth.user!.id).maybeSingle(),
  ]);
  if (!factory || !member || (member.valid_until && new Date(member.valid_until) <= new Date())) notFound();
  return (
    <FactoryProvider value={{ id: factory.id, name: factory.name, timezone: factory.timezone, role: member.role as Role, extraRoles: (member.extra_roles ?? []) as Role[] }}>
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-ink-900 sm:text-2xl">{factory.name}</h1>
        <FactoryNav />
        {children}
      </div>
    </FactoryProvider>
  );
}
