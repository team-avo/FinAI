import { SignupsConsole } from "@/components/admin/signups-console";
import { adminMetadata, requireSuperAdmin } from "@/lib/auth/require-super-admin";

export const generateMetadata = () => adminMetadata("Sign-ups");

export default async function AdminSignupsPage() {
  await requireSuperAdmin("/admin/signups");
  return <SignupsConsole />;
}
