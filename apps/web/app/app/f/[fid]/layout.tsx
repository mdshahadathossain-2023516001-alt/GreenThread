import { notFound } from "next/navigation";
import { FactoryProvider, type Role } from "@/components/app/FactoryContext";
import { FactoryBottomBar, FactoryRail } from "@/components/app/FactoryNav";
import { getT } from "@/lib/i18n/server";
import { stopOnFault } from "@/lib/http";
import { serverClient } from "@/lib/supabase-server";

export default async function FactoryLayout({ children, params }: { children: React.ReactNode; params: Promise<{ fid: string }> }) {
  const { fid } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(fid)) notFound();
  const supabase = await serverClient();
  const { data: auth } = await supabase.auth.getUser();
  const [{ data: factory, error: factoryFault }, { data: member, error: memberFault }] = await Promise.all([
    supabase.from("factories").select("id, name, timezone").eq("id", fid).maybeSingle(),
    supabase.from("factory_members").select("role, extra_roles, valid_until").eq("factory_id", fid).eq("user_id", auth.user!.id).maybeSingle(),
  ]);
  stopOnFault(factoryFault, memberFault);
  if (!factory || !member || (member.valid_until && new Date(member.valid_until) <= new Date())) notFound();
  const { t } = await getT("common");
  return (
    <FactoryProvider value={{ id: factory.id, name: factory.name, timezone: factory.timezone, role: member.role as Role, extraRoles: (member.extra_roles ?? []) as Role[] }}>
      {/* phones: the factory's name above the screen; the rail shows it from md up */}
      <div className="mb-4 md:sr-only">
        <p className="ledger text-subtle">{t("shell.factory")}</p>
        <h1 className="font-semibold text-fg">{factory.name}</h1>
      </div>
      <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <FactoryRail />
        {/* bottom padding keeps the phone navigation bar from covering the end of the page */}
        <div className="min-w-0 pb-24 md:pb-0">{children}</div>
      </div>
      <FactoryBottomBar />
    </FactoryProvider>
  );
}
