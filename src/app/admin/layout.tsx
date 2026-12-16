import { IBM_Plex_Mono, Schibsted_Grotesk } from "next/font/google";
import { AdminShell } from "@/components/admin/admin-shell";
import { adminMetadata, requireSuperAdmin } from "@/lib/auth/require-super-admin";

const sans = Schibsted_Grotesk({ subsets: ["latin"], variable: "--a-sans", display: "swap" });
const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--a-mono",
  display: "swap",
});

export const generateMetadata = () => adminMetadata();

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireSuperAdmin("/admin");
  return (
    <AdminShell admin={admin} fontClass={`${sans.variable} ${mono.variable}`}>
      {children}
    </AdminShell>
  );
}
