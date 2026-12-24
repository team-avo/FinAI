import { and, asc, count, eq, gte, inArray, sql } from "drizzle-orm";
import { APPROVALS_PAGE_TYPES } from "@/lib/approvals/page-types";
import { zohoBooks } from "@/lib/books";
import { db } from "@/lib/db/client";
import {
  aiConversations,
  approvalQueue,
  contacts,
  organizations,
  orgSignups,
  signupRequests,
  users,
  zohoConnections,
} from "@/lib/db/schema";
import type { ClientInfo } from "@/lib/portal/statements";
import { GST_STATES } from "@/lib/zoho/client-details";
import { listZohoCustomers } from "@/lib/zoho/invoices";
import { protectedProcedure, router } from "../init";

/** "MH" → "Maharashtra", for Zoho's place-of-supply codes. */
function stateFromCode(code?: string): string | null {
  if (!code) return null;
  const c = code.trim().toUpperCase();
  return Object.values(GST_STATES).find((s) => s.code === c)?.name ?? null;
}

/**
 * The customer dashboard (/dashboard): who they are, how far setup has got,
 * and what's waiting for them. Everything is scoped to the caller's own org.
 */
export const homeRouter = router({
  overview: protectedProcedure.query(async ({ ctx }) => {
    const monthStart = sql`date_trunc('month', now())`;
    const [[org], [me], [signup], [zoho], [whatsapp], [pending], [reviewed], [ever], [self]] =
      await Promise.all([
        db
          .select({
            name: organizations.name,
            gstin: organizations.gstin,
            city: organizations.city,
            state: organizations.state,
            plan: organizations.plan,
          })
          .from(organizations)
          .where(eq(organizations.id, ctx.orgId))
          .limit(1),
        db
          .select({ name: users.name, email: users.email, emailVerified: users.emailVerified })
          .from(users)
          .where(eq(users.id, ctx.userId))
          .limit(1),
        // Set for companies that came in through the landing page's sign-up.
        db
          .select({ plan: signupRequests.plan, approvedAt: signupRequests.statusChangedAt })
          .from(signupRequests)
          .where(eq(signupRequests.orgId, ctx.orgId))
          .limit(1),
        db
          .select({ zohoOrgName: zohoConnections.zohoOrgName })
          .from(zohoConnections)
          .where(eq(zohoConnections.orgId, ctx.orgId))
          .limit(1),
        db
          .select({ n: count() })
          .from(aiConversations)
          .where(
            and(eq(aiConversations.orgId, ctx.orgId), eq(aiConversations.channel, "whatsapp")),
          ),
        db
          .select({ n: count() })
          .from(approvalQueue)
          .where(
            and(
              eq(approvalQueue.orgId, ctx.orgId),
              inArray(approvalQueue.type, APPROVALS_PAGE_TYPES),
              eq(approvalQueue.status, "pending"),
            ),
          ),
        db
          .select({ n: count() })
          .from(approvalQueue)
          .where(
            and(
              eq(approvalQueue.orgId, ctx.orgId),
              inArray(approvalQueue.status, ["approved", "edited"]),
              gte(approvalQueue.reviewedAt, monthStart),
            ),
          ),
        db.select({ n: count() }).from(approvalQueue).where(eq(approvalQueue.orgId, ctx.orgId)),
        // Set for companies that signed themselves up at /signup.
        db
          .select({
            createdAt: orgSignups.createdAt,
            softwareSkipped: orgSignups.softwareSkipped,
            nextStepsHiddenAt: orgSignups.nextStepsHiddenAt,
          })
          .from(orgSignups)
          .where(eq(orgSignups.orgId, ctx.orgId))
          .limit(1),
      ]);

    return {
      company: {
        name: org?.name ?? "Your company",
        gstin: org?.gstin ?? null,
        place: [org?.city, org?.state].filter(Boolean).join(", ") || null,
      },
      me: { name: me?.name ?? "", email: me?.email ?? "", role: ctx.role },
      plan: org?.plan ?? signup?.plan ?? null,
      approvedAt: signup?.approvedAt ?? self?.createdAt ?? null,
      // Companies that signed themselves up get "Next steps" and the confirm-email banner.
      selfSignup: self
        ? {
            emailVerified: !!me?.emailVerified,
            nextStepsHidden: !!self.nextStepsHiddenAt,
          }
        : null,
      zoho: { connected: !!zoho, orgName: zoho?.zohoOrgName ?? null },
      whatsappUsed: whatsapp.n > 0,
      approvals: { pending: pending.n, reviewedThisMonth: reviewed.n, total: ever.n },
    };
  }),

  /**
   * Every client the company bills (Clients page). Same source rule as the
   * books feed (aggregate.get): Zoho Books when the company is connected,
   * otherwise FinAI's own contacts. Totals come from the feed's invoices.
   */
  clients: protectedProcedure.query(
    async ({ ctx }): Promise<{ source: "zoho" | "db"; clients: ClientInfo[] }> => {
      // zohoBooks keeps the demo org on its seeded local books (see aggregate.get).
      const connection = await zohoBooks(ctx.userId, ctx.orgId);
      if (connection) {
        try {
          const list = await listZohoCustomers(connection);
          return {
            source: "zoho",
            clients: list.map((z) => ({
              id: z.contact_id,
              name: z.contact_name,
              company: z.company_name || null,
              email: z.email || null,
              phone: z.phone || null,
              gstin: z.gst_no || null,
              state: z.billing_address?.state || stateFromCode(z.place_of_contact),
            })),
          };
        } catch (err) {
          console.error("[home.clients] Zoho fetch failed, using FinAI's contacts:", err);
        }
      }
      const rows = await db
        .select({
          id: contacts.id,
          name: contacts.name,
          email: contacts.email,
          phone: contacts.phone,
          gstin: contacts.gstin,
          state: contacts.billingState,
        })
        .from(contacts)
        .where(and(eq(contacts.orgId, ctx.orgId), inArray(contacts.type, ["customer", "both"])))
        .orderBy(asc(contacts.name));
      return { source: "db", clients: rows };
    },
  ),
});
