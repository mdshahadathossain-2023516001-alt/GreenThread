import { SecuritySettings, type AuthEvent } from "@/components/app/SecuritySettings";
import { serverClient } from "@/lib/supabase-server";

// /app/settings: the person's own account, whatever factory they work in.
export default async function AccountSettings({ searchParams }: { searchParams: Promise<{ need?: string }> }) {
  const supabase = await serverClient();
  const { data: auth } = await supabase.auth.getUser();
  const user = auth.user!;
  const [{ data: events }, { need }] = await Promise.all([
    supabase.from("auth_events").select("id, event, ip_prefix, created_at").eq("user_id", user.id).order("id", { ascending: false }).limit(10),
    searchParams,
  ]);
  return (
    <SecuritySettings email={user.email ?? ""} methods={(user.identities ?? []).map((i) => i.provider)}
      twoStep={!!user.factors?.some((x) => x.status === "verified")} events={(events ?? []) as AuthEvent[]} needsCode={need === "code"} />
  );
}
