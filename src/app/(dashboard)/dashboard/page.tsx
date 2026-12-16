import { CustomerHome } from "@/components/home/customer-home";

export const metadata = { title: "Home" };

/**
 * The customer dashboard: where an approved company lands after signing in.
 * (The older widget grid, DashboardGrid, is kept in components/ for later.)
 */
export default function DashboardPage() {
  return <CustomerHome />;
}
