import Link from "next/link";
import { redirect } from "next/navigation";
import { getT } from "@/lib/i18n/server";
import { serverClient } from "@/lib/supabase-server";

export default async function FactoryPicker() {
  const supabase = await serverClient();
  const { data: auth } = await supabase.auth.getUser();
  const { t } = await getT("common");
  const { data: members } = await supabase.from("factory_members").select("factory_id, role, valid_until").eq("user_id", auth.user!.id);
  const active = (members ?? []).filter((m) => !m.valid_until || new Date(m.valid_until) > new Date());
  const { data: factories } = active.length
    ? await supabase.from("factories").select("id, name, city, country").in("id", active.map((m) => m.factory_id))
    : { data: [] };
  if (factories?.length === 1) redirect(`/app/f/${factories[0].id}`);
  const role = new Map(active.map((m) => [m.factory_id, m.role]));
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t("choose_factory")}</h1>
      {!factories?.length ? (
        <p className="rounded-xl border border-dashed border-ink-300 bg-white p-6 text-ink-600">{t("no_factories")}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {factories.map((f) => (
            <li key={f.id}>
              <Link href={`/app/f/${f.id}`} className="block rounded-xl border border-ink-200 bg-white p-4 shadow-sm hover:border-brand-500">
                <p className="font-medium text-brand-800">{f.name}</p>
                <p className="text-sm text-ink-600">{[f.city, f.country].filter(Boolean).join(", ")} · {t(`roles.${role.get(f.id)}`)}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
