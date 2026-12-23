import { ReportsConsole } from "@/components/admin/reports-console";
import { adminMetadata, requireSuperAdmin } from "@/lib/auth/require-super-admin";

export const generateMetadata = () => adminMetadata("Reports");

export default async function AdminReportsPage() {
  await requireSuperAdmin("/admin/reports");
  return <ReportsConsole />;
}
