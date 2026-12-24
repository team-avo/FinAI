import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { provisionOrgForUser } from "@/lib/auth/provision";
import { db } from "@/lib/db/client";
import {
  joinRequests,
  memberships,
  organizations,
  orgSignups,
  users,
  type WhatsAppCode,
  whatsappLinks,
} from "@/lib/db/schema";
import { emailConfigured, sendJoinRequestEmail } from "@/lib/email/resend";
import { pincodeIn, stateCodeFor } from "@/lib/gst/gstin";
import { prettyIndianMobile } from "./codes";

/**
 * The company side of self sign-up: the company made when the owner confirms
 * their number, the business details saved on step 2, and the finish.
 */

export type SignupStep = "business" | "software" | "password";

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "https://pency.ai").replace(/\/$/, "");

/**
 * Give a newly confirmed owner their company: an org they own (with a chart of
 * accounts), their WhatsApp number linked to it, and a sign-up row at step 2.
 */
export async function setUpNewCompany(args: {
  userId: string;
  name: string;
  email: string;
  code: Pick<WhatsAppCode, "phone" | "plan">;
}): Promise<string> {
  const orgId = await provisionOrgForUser({ id: args.userId, name: args.name, email: args.email });
  await db
    .update(organizations)
    .set({
      phone: args.code.phone,
      email: args.email,
      plan: args.code.plan ?? "basic",
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, orgId));
  await db.insert(orgSignups).values({ orgId, userId: args.userId }).onConflictDoNothing();
  // The code proved the number is theirs, so it can talk to the books straight away.
  await db
    .insert(whatsappLinks)
    .values({
      phone: args.code.phone,
      orgId,
      userId: args.userId,
      canInvoice: true,
      linkedBy: "signup",
    })
    .onConflictDoNothing();
  return orgId;
}

/** The sign-up still in progress for a company, or null when it's done (or never was). */
export async function openSignup(orgId: string) {
  if (!orgId) return null;
  const [row] = await db
    .select()
    .from(orgSignups)
    .where(and(eq(orgSignups.orgId, orgId), isNull(orgSignups.completedAt)))
    .limit(1);
  return row ?? null;
}

export async function setSignupStep(
  orgId: string,
  step: SignupStep,
  extra: { softwareSkipped?: boolean; detailsSource?: string } = {},
) {
  await db
    .update(orgSignups)
    .set({ step, ...extra })
    .where(eq(orgSignups.orgId, orgId));
}

/** Another company on pency.ai that already uses this GSTIN. */
export async function gstinTakenBy(gstin: string, exceptOrgId: string) {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(
      and(
        eq(sql`upper(${organizations.gstin})`, gstin.toUpperCase()),
        ne(organizations.id, exceptOrgId),
      ),
    )
    .limit(1);
  return org ?? null;
}

export type BusinessDetails =
  | {
      kind: "gst";
      gstin: string;
      pan: string;
      legalName: string;
      address: string;
      state: string;
      source: "lookup" | "typed";
    }
  | { kind: "pan"; pan: string; businessName: string; address: string; state: string };

/** Put the business details on the company and move sign-up to step 3. */
export async function saveBusinessDetails(orgId: string, details: BusinessDetails) {
  const name = details.kind === "gst" ? details.legalName : details.businessName;
  await db
    .update(organizations)
    .set({
      name: name.trim().slice(0, 255),
      gstin: details.kind === "gst" ? details.gstin : null,
      pan: details.pan,
      address: details.address.trim(),
      state: details.state,
      stateCode: stateCodeFor(details.state),
      pincode: pincodeIn(details.address),
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, orgId));
  await setSignupStep(orgId, "software", {
    detailsSource: details.kind === "gst" ? details.source : "pan",
  });
}

/** The password is set: sign-up is finished and the dashboard opens. */
export async function finishSignup(orgId: string) {
  await db
    .update(orgSignups)
    .set({ step: "password", completedAt: new Date() })
    .where(and(eq(orgSignups.orgId, orgId), isNull(orgSignups.completedAt)));
}

/**
 * Tell the owners of the company with this GSTIN that the person signing up
 * would like to join. Each person asks a company once. The owner's identity is
 * never shown to the person asking.
 */
export async function askToJoin(args: {
  requesterUserId: string;
  requesterOrgId: string;
  gstin: string;
}): Promise<{ sent: boolean }> {
  const target = await gstinTakenBy(args.gstin, args.requesterOrgId);
  if (!target) return { sent: false };

  const [asked] = await db
    .insert(joinRequests)
    .values({ orgId: target.id, requesterUserId: args.requesterUserId })
    .onConflictDoNothing()
    .returning({ id: joinRequests.id });
  // Already asked: say it went, without telling the owner a second time.
  if (!asked) return { sent: true };

  const [me] = await db
    .select({ name: users.name, phone: whatsappLinks.phone })
    .from(users)
    .leftJoin(whatsappLinks, eq(whatsappLinks.userId, users.id))
    .where(eq(users.id, args.requesterUserId))
    .limit(1);
  const owners = await db
    .select({ email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, target.id), eq(memberships.role, "owner")));

  if (!emailConfigured() || owners.length === 0) {
    console.error(`[signup] join request for org ${target.id} saved but no email went out`);
    return { sent: true };
  }
  for (const owner of owners) {
    try {
      await sendJoinRequestEmail({
        to: owner.email,
        orgName: target.name,
        requesterName: me?.name ?? "Someone",
        requesterPhone: me?.phone ? prettyIndianMobile(me.phone) : "no number given",
        teamUrl: `${appUrl()}/settings?tab=team`,
      });
    } catch (err) {
      console.error(
        "[signup] join request email failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  return { sent: true };
}
