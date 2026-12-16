import { redirect } from "next/navigation";

// Sign-ups is the portal's only section for now. When analytics arrives it can
// become the overview here.
export default function AdminHome() {
  redirect("/admin/signups");
}
