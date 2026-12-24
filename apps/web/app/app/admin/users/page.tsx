import { UsersAdmin } from "@/components/admin/UsersAdmin";
import { platformAdminPage } from "@/lib/admin-page";

export default async function AdminUsers() {
  await platformAdminPage();
  return <UsersAdmin />;
}
