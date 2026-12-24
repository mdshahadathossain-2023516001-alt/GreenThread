import { SecurityAdmin } from "@/components/admin/SecurityAdmin";
import { platformAdminPage } from "@/lib/admin-page";

export default async function AdminSecurity() {
  await platformAdminPage();
  return <SecurityAdmin />;
}
