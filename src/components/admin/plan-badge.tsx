import { Crown, Rocket, Sprout } from "lucide-react";
import type { PlanId } from "@/lib/signups/rules";
import a from "./admin.module.css";

export const PLAN: Record<PlanId, { label: string; icon: typeof Sprout; tone: string }> = {
  basic: { label: "Basic", icon: Sprout, tone: a.planBasic },
  pro: { label: "Pro", icon: Rocket, tone: a.planPro },
  exclusive: { label: "Exclusive", icon: Crown, tone: a.planExclusive },
};

export function PlanBadge({ plan }: { plan: PlanId }) {
  const p = PLAN[plan];
  const Icon = p.icon;
  return (
    <span className={`${a.plan} ${p.tone}`}>
      <Icon size={13} />
      {p.label}
    </span>
  );
}
