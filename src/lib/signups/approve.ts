import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { invites, organizations, signupRequests } from "@/lib/db/schema";
import { sendApprovalEmail } from "@/lib/email/resend";

/**
 * Approving a company's sign-up (from the super-admin portal):
 *
 *   1. creates the company's organization in FinAI from the sign-up details,
 *   2. creates an owner invite for the contact's email,
 *   3. emails them a link to set their password (/invite/<token>).
 *
 * The account itself is made when they open the link and choose a password,
 * so FinAI never sets or sends a password. If email isn't set up or fails, the
 * portal shows the link so the team can send it themselves.
 */

const INVITE_DAYS = 14;

const appUrl = () => process.env.NEXT_PUBLIC_APP_URL || "https://finai-avo.vercel.app";
export const inviteUrl = (token: string) => `${appUrl()}/invite/${token}`;

export type ApprovalDelivery = {
  url: string;
  expiresAt: Date;
  emailed: boolean;
  /** Why the email didn't go out, when it didn't. */
  emailProblem: string | null;
};

export async function approveSignup(signupId: string, adminUserId: string) {
  const approved = await db.transaction(async (tx) => {
    const [s] = await tx
      .select()
      .from(signupRequests)
      .where(eq(signupRequests.id, signupId))
      .for("update")
      .limit(1);
    if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "That sign-up no longer exists." });
    if (s.status === "approved") {
      throw new TRPCError({
        code: "CONFLICT",
        message: "This company is already approved. Use “Resend email” to send the link again.",
      });
    }

    const [org] = await tx
      .insert(organizations)
      .values({
        name: s.companyName,
        gstin: s.gstin,
        pan: s.pan,
        // The first two digits of a GSTIN are the state code.
        stateCode: s.gstin?.slice(0, 2) ?? null,
        address: s.address,
        city: s.city,
        state: s.state,
        pincode: s.pincode,
        phone: s.phone,
        email: s.email,
        plan: s.plan,
      })
      .returning({ id: organizations.id });

    const token = newToken();
    const expiresAt = inviteExpiry();
    const [invite] = await tx
      .insert(invites)
      .values({
        orgId: org.id,
        email: s.email,
        role: "owner",
        token,
        invitedBy: adminUserId,
        expiresAt,
      })
      .returning({ id: invites.id });

    await tx
      .update(signupRequests)
      .set({
        status: "approved",
        statusChangedAt: sql`now()`,
        statusChangedBy: adminUserId,
        orgId: org.id,
        inviteId: invite.id,
        inviteEmailedAt: null,
      })
      .where(eq(signupRequests.id, s.id));

    return { signup: s, orgId: org.id, token, expiresAt };
  });

  // A chart of accounts so the company's ledger works, as for any new org.
  try {
    const { ensureOrgSeeded } = await import("@/lib/db/seed");
    await ensureOrgSeeded(approved.orgId);
  } catch (err) {
    console.error("[signups] couldn't seed the chart of accounts for", approved.orgId, err);
  }

  return deliver(approved.signup, approved.token, approved.expiresAt);
}

/**
 * Send the approval email again. An expired link is replaced with a new one;
 * once they've set their password there's nothing to resend.
 */
export async function resendApproval(signupId: string): Promise<ApprovalDelivery> {
  const { signup, invite } = await approvedInvite(signupId);
  let { token, expiresAt } = invite;
  if (expiresAt.getTime() < Date.now()) {
    token = newToken();
    expiresAt = inviteExpiry();
    await db.update(invites).set({ token, expiresAt }).where(eq(invites.id, invite.id));
  }
  return deliver(signup, token, expiresAt);
}

/** The current set-password link, for the team to copy. */
export async function approvalLink(signupId: string) {
  const { invite } = await approvedInvite(signupId);
  return {
    url: inviteUrl(invite.token),
    expiresAt: invite.expiresAt,
    expired: invite.expiresAt.getTime() < Date.now(),
  };
}

async function approvedInvite(signupId: string) {
  const [row] = await db
    .select({ signup: signupRequests, invite: invites })
    .from(signupRequests)
    .leftJoin(invites, eq(invites.id, signupRequests.inviteId))
    .where(eq(signupRequests.id, signupId))
    .limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That sign-up no longer exists." });
  if (row.signup.status !== "approved" || !row.invite) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Approve this company first." });
  }
  if (row.invite.status !== "pending") {
    throw new TRPCError({
      code: "CONFLICT",
      message: "They've already set their password and signed in.",
    });
  }
  return { signup: row.signup, invite: row.invite };
}

async function deliver(
  signup: typeof signupRequests.$inferSelect,
  token: string,
  expiresAt: Date,
): Promise<ApprovalDelivery> {
  const url = inviteUrl(token);
  const result = await sendApprovalEmail({
    to: signup.email,
    contactName: signup.contactName,
    companyName: signup.companyName,
    url,
    expiresAt,
  });
  if (result.sent) {
    await db
      .update(signupRequests)
      .set({ inviteEmailedAt: sql`now()` })
      .where(eq(signupRequests.id, signup.id));
  } else {
    console.warn(`[signups] approval email for ${signup.id} not sent: ${result.reason}`);
  }
  return { url, expiresAt, emailed: result.sent, emailProblem: result.sent ? null : result.reason };
}

const newToken = () => randomBytes(24).toString("hex");
const inviteExpiry = () => new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
