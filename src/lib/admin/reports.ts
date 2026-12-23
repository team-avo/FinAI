import { and, asc, count, desc, eq, gte, isNotNull, lt, type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  customerPayments,
  memberships,
  organizations,
  signupRequests,
  users,
  whatsappLinks,
} from "@/lib/db/schema";
import type { PlanId } from "@/lib/signups/rules";
import { maskPhone } from "@/lib/whatsapp/join-code";
import { lastTwelveMonths, monthKey, type Period } from "./periods";

/**
 * The super-admin reports: every customer company, its plan, how long it has
 * been with FinAI and what it has paid. Revenue comes from customer_payments;
 * `paymentsLive` is false until the first payment is recorded, and the portal
 * shows "₹XX" until then.
 */

/** Paid rows only, optionally within a period. */
function paidIn(period?: Pick<Period, "start" | "end">): SQL | undefined {
  return and(
    eq(customerPayments.status, "paid"),
    period?.start ? gte(customerPayments.paidAt, period.start) : undefined,
    period?.end ? lt(customerPayments.paidAt, period.end) : undefined,
  );
}

/** Sum of paid amounts matching `where`, as a number. */
const paidSum = (where: SQL | undefined) =>
  sql<string>`coalesce(sum(${customerPayments.amount}) filter (where ${where}), 0)`;

/** Has any payment been recorded yet, i.e. is the payment gateway connected? */
export async function paymentsLive(): Promise<boolean> {
  const [row] = await db.select({ id: customerPayments.id }).from(customerPayments).limit(1);
  return Boolean(row);
}

/** Revenue across every company in a period. */
export async function totalRevenue(period: Pick<Period, "start" | "end">): Promise<number> {
  const [row] = await db.select({ total: paidSum(paidIn(period)) }).from(customerPayments);
  return Number(row?.total ?? 0);
}

export interface CompanyRow {
  id: string;
  name: string;
  gstin: string | null;
  city: string | null;
  state: string | null;
  plan: PlanId | null;
  ownerName: string | null;
  ownerEmail: string | null;
  /** People with a FinAI login in the company. */
  members: number;
  /** WhatsApp numbers linked to it. */
  numbers: number;
  /** When the company was created on FinAI. */
  since: Date;
  /** Paid in the period. */
  revenue: number;
  /** Paid ever. */
  lifetime: number;
  lastPaidAt: Date | null;
}

/** Every customer company with its plan, people and revenue in the period. */
export async function companyRows(period: Pick<Period, "start" | "end">): Promise<CompanyRow[]> {
  const [orgs, signupPlans, owners, memberCounts, numberCounts, money] = await Promise.all([
    db
      .select({
        id: organizations.id,
        name: organizations.name,
        gstin: organizations.gstin,
        city: organizations.city,
        state: organizations.state,
        plan: organizations.plan,
        since: organizations.createdAt,
      })
      .from(organizations),
    // A company's latest sign-up, for companies with no plan of their own.
    db
      .selectDistinctOn([signupRequests.orgId], {
        orgId: signupRequests.orgId,
        plan: signupRequests.plan,
      })
      .from(signupRequests)
      .where(isNotNull(signupRequests.orgId))
      .orderBy(signupRequests.orgId, desc(signupRequests.createdAt)),
    // The first owner of each company.
    db
      .selectDistinctOn([memberships.orgId], {
        orgId: memberships.orgId,
        name: users.name,
        email: users.email,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.role, "owner"))
      .orderBy(memberships.orgId, asc(memberships.createdAt)),
    db
      .select({ orgId: memberships.orgId, n: count() })
      .from(memberships)
      .groupBy(memberships.orgId),
    db
      .select({ orgId: whatsappLinks.orgId, n: count() })
      .from(whatsappLinks)
      .groupBy(whatsappLinks.orgId),
    db
      .select({
        orgId: customerPayments.orgId,
        revenue: paidSum(paidIn(period)),
        lifetime: paidSum(paidIn()),
        // Decoded like the column, so the time isn't read in the server's zone.
        lastPaidAt:
          sql<Date | null>`max(case when ${paidIn()} then ${customerPayments.paidAt} end)`.mapWith(
            customerPayments.paidAt,
          ),
      })
      .from(customerPayments)
      .groupBy(customerPayments.orgId),
  ]);

  const byOrg = <T extends { orgId: string | null }>(rows: T[]) =>
    new Map(rows.flatMap((r) => (r.orgId ? [[r.orgId, r] as const] : [])));
  const planOf = byOrg(signupPlans);
  const ownerOf = byOrg(owners);
  const membersOf = byOrg(memberCounts);
  const numbersOf = byOrg(numberCounts);
  const moneyOf = byOrg(money);

  return orgs.map((o) => {
    const owner = ownerOf.get(o.id);
    const paid = moneyOf.get(o.id);
    return {
      id: o.id,
      name: o.name,
      gstin: o.gstin,
      city: o.city,
      state: o.state,
      plan: o.plan ?? planOf.get(o.id)?.plan ?? null,
      ownerName: owner?.name ?? null,
      ownerEmail: owner?.email ?? null,
      members: membersOf.get(o.id)?.n ?? 0,
      numbers: numbersOf.get(o.id)?.n ?? 0,
      since: o.since,
      revenue: Number(paid?.revenue ?? 0),
      lifetime: Number(paid?.lifetime ?? 0),
      lastPaidAt: paid?.lastPaidAt ?? null,
    };
  });
}

/** One company in full: details, people, numbers, revenue and payments. */
export async function companyDetail(
  orgId: string,
  period: Pick<Period, "start" | "end">,
  fy: Pick<Period, "start" | "end">,
  now: Date = new Date(),
) {
  const months = lastTwelveMonths(now);
  const [[org], [signup], people, numbers, [totals], recent, payments] = await Promise.all([
    db
      .select({
        id: organizations.id,
        name: organizations.name,
        gstin: organizations.gstin,
        city: organizations.city,
        state: organizations.state,
        email: organizations.email,
        phone: organizations.phone,
        plan: organizations.plan,
        since: organizations.createdAt,
      })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1),
    db
      .select({
        plan: signupRequests.plan,
        contactName: signupRequests.contactName,
        contactRole: signupRequests.contactRole,
        email: signupRequests.email,
        phone: signupRequests.phone,
        businessType: signupRequests.businessType,
        accountingSoftware: signupRequests.accountingSoftware,
        signedUpAt: signupRequests.createdAt,
      })
      .from(signupRequests)
      .where(eq(signupRequests.orgId, orgId))
      .orderBy(desc(signupRequests.createdAt))
      .limit(1),
    db
      .select({
        name: users.name,
        email: users.email,
        role: memberships.role,
        joinedAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId))
      .orderBy(asc(memberships.createdAt)),
    db
      .select({
        phone: whatsappLinks.phone,
        canInvoice: whatsappLinks.canInvoice,
        linkedAt: whatsappLinks.linkedAt,
      })
      .from(whatsappLinks)
      .where(eq(whatsappLinks.orgId, orgId))
      .orderBy(asc(whatsappLinks.linkedAt)),
    db
      .select({
        period: paidSum(paidIn(period)),
        fy: paidSum(paidIn(fy)),
        lifetime: paidSum(paidIn()),
        payments: sql<number>`count(*) filter (where ${paidIn()})`.mapWith(Number),
      })
      .from(customerPayments)
      .where(eq(customerPayments.orgId, orgId)),
    // Paid in the last 12 months, bucketed by month below.
    db
      .select({ amount: customerPayments.amount, paidAt: customerPayments.paidAt })
      .from(customerPayments)
      .where(and(eq(customerPayments.orgId, orgId), paidIn({ start: months[0].start, end: null }))),
    db
      .select({
        id: customerPayments.id,
        amount: customerPayments.amount,
        currency: customerPayments.currency,
        status: customerPayments.status,
        plan: customerPayments.plan,
        paidAt: customerPayments.paidAt,
        provider: customerPayments.provider,
        providerRef: customerPayments.providerRef,
      })
      .from(customerPayments)
      .where(eq(customerPayments.orgId, orgId))
      .orderBy(desc(customerPayments.paidAt))
      .limit(100),
  ]);
  if (!org) return null;

  const byMonth = new Map<string, number>();
  for (const p of recent) {
    const key = monthKey(p.paidAt);
    byMonth.set(key, (byMonth.get(key) ?? 0) + Number(p.amount));
  }

  return {
    company: { ...org, plan: org.plan ?? signup?.plan ?? null, ownPlan: org.plan },
    signup: signup ?? null,
    people,
    numbers: numbers.map((n) => ({ ...n, phone: maskPhone(n.phone) })),
    revenue: {
      period: Number(totals?.period ?? 0),
      fy: Number(totals?.fy ?? 0),
      lifetime: Number(totals?.lifetime ?? 0),
      payments: totals?.payments ?? 0,
      months: months.map((m) => ({ key: m.key, label: m.label, amount: byMonth.get(m.key) ?? 0 })),
    },
    payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
  };
}

/** Set (or clear) a company's plan. Returns false if there's no such company. */
export async function setCompanyPlan(orgId: string, plan: PlanId | null): Promise<boolean> {
  const rows = await db
    .update(organizations)
    .set({ plan, updatedAt: new Date() })
    .where(eq(organizations.id, orgId))
    .returning({ id: organizations.id });
  return rows.length > 0;
}
