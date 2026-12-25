import { FactoriesAdmin } from "@/components/admin/FactoriesAdmin";
import { platformAdminPage } from "@/lib/admin-page";

export default async function AdminFactories() {
  await platformAdminPage();
  return <FactoriesAdmin />;
}
