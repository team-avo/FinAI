import { Resend } from "resend";

// Lazy init so the module doesn't crash at import time when the env is
// missing (dev without .env.local, build prerender steps, etc.).
let _resend: Resend | null = null;
function getResend(): Resend {
  if (_resend) return _resend;
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    throw new Error("RESEND_API_KEY is not configured — cannot send email.");
  }
  _resend = new Resend(key);
  return _resend;
}

const FROM = process.env.EMAIL_FROM ?? "pency.ai <noreply@finai.advertout.in>";

export async function sendInvoiceEmail({
  to,
  contactName,
  invoiceNumber,
  amount,
  dueDate,
  pdfBuffer,
}: {
  to: string;
  contactName: string;
  invoiceNumber: string;
  amount: string;
  dueDate?: string;
  pdfBuffer?: Buffer;
}) {
  const attachments = pdfBuffer
    ? [
        {
          filename: `${invoiceNumber}.pdf`,
          content: pdfBuffer,
        },
      ]
    : undefined;

  return getResend().emails.send({
    from: FROM,
    to,
    subject: `Invoice ${invoiceNumber} from AdvertOut`,
    html: `
      <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
        <h2 style="font-size: 18px; font-weight: 600; margin: 0 0 16px;">Invoice ${invoiceNumber}</h2>
        <p style="font-size: 14px; color: #555;">Dear ${contactName},</p>
        <p style="font-size: 14px; color: #555;">
          Please find your invoice attached. The total amount due is <strong>${amount}</strong>
          ${dueDate ? ` due by <strong>${dueDate}</strong>` : ""}.
        </p>
        <p style="font-size: 14px; color: #555;">
          For any queries, please reply to this email.
        </p>
        <p style="font-size: 12px; color: #999; margin-top: 32px;">
          Powered by pency.ai — AdvertOut
        </p>
      </div>
    `,
    attachments,
  });
}

export async function sendMagicLinkEmail({ to, url }: { to: string; url: string }) {
  return getResend().emails.send({
    from: FROM,
    to,
    subject: "Sign in to pency.ai",
    html: `
      <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
        <h2 style="font-size: 18px; font-weight: 600; margin: 0 0 16px;">Sign in to pency.ai</h2>
        <p style="font-size: 14px; color: #555;">Click the link below to sign in:</p>
        <a
          href="${url}"
          style="display: inline-block; background: #00a884; color: #fff; font-weight: 600; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; margin: 16px 0;"
        >
          Sign in to pency.ai
        </a>
        <p style="font-size: 12px; color: #999;">
          This link expires in 15 minutes. If you didn't request this, you can ignore this email.
        </p>
      </div>
    `,
  });
}

export async function sendInviteEmail({
  to,
  orgName,
  inviterName,
  role,
  url,
}: {
  to: string;
  orgName: string;
  inviterName?: string;
  role: string;
  url: string;
}) {
  const roleLine =
    role === "viewer"
      ? "You'll be able to review the books and GST reports (read-only)."
      : "You'll be able to work on the books.";
  return getResend().emails.send({
    from: FROM,
    to,
    subject: `You're invited to ${orgName} on pency.ai`,
    html: `
      <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
        <h2 style="font-size: 18px; font-weight: 600; margin: 0 0 16px;">Join ${orgName} on pency.ai</h2>
        <p style="font-size: 14px; color: #555;">
          ${inviterName ? `${inviterName} has invited you` : "You've been invited"} to join <strong>${orgName}</strong>'s books on pency.ai as a <strong>${role}</strong>. ${roleLine}
        </p>
        <a
          href="${url}"
          style="display: inline-block; background: #00a884; color: #fff; font-weight: 600; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; margin: 16px 0;"
        >
          Accept invitation
        </a>
        <p style="font-size: 12px; color: #999;">
          Sign in or create your account with this email address (${to}) to join. This invite expires in 7 days.
        </p>
      </div>
    `,
  });
}

/** Whether email can be sent at all (a Resend API key is configured). */
export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

/** Names and company names come from a public form, so escape them for HTML. */
function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

/**
 * Tell a company its pency.ai sign-up was approved, with the link to set the
 * owner's password. Never throws: reports whether it went out, so the admin
 * portal can offer the link to copy when email isn't set up or fails.
 */
export async function sendApprovalEmail({
  to,
  contactName,
  companyName,
  url,
  expiresAt,
}: {
  to: string;
  contactName: string;
  companyName: string;
  url: string;
  expiresAt: Date;
}): Promise<{ sent: true } | { sent: false; reason: string }> {
  if (!emailConfigured()) return { sent: false, reason: "Email isn't set up (no RESEND_API_KEY)." };
  const first = escapeHtml(contactName.trim().split(/\s+/)[0] || "there");
  const company = escapeHtml(companyName);
  const until = expiresAt.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    timeZone: "Asia/Kolkata",
  });
  try {
    const { error } = await getResend().emails.send({
      from: FROM,
      to,
      subject: `You're approved: welcome to pency.ai, ${companyName}`,
      html: `
      <div style="font-family: -apple-system, 'Segoe UI', sans-serif; max-width: 520px; margin: 0 auto; padding: 28px 24px; color: #111b21;">
        <p style="font-size: 20px; font-weight: 700; margin: 0 0 20px;">pency<span style="color: #00a884;">.ai</span></p>
        <h2 style="font-size: 20px; font-weight: 700; margin: 0 0 12px;">You're in, ${first}!</h2>
        <p style="font-size: 15px; line-height: 1.55; color: #3b4a54; margin: 0 0 8px;">
          We've reviewed and approved <strong>${company}</strong>'s pency.ai account.
        </p>
        <p style="font-size: 15px; line-height: 1.55; color: #3b4a54; margin: 0;">
          Set your password to sign in. Your dashboard will walk you through connecting Zoho Books and WhatsApp.
        </p>
        <a href="${url}" style="display: inline-block; margin: 22px 0; padding: 12px 22px; border-radius: 10px; background: #00a884; color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none;">
          Set your password
        </a>
        <p style="font-size: 12.5px; line-height: 1.5; color: #667781; margin: 0;">
          This link is for ${escapeHtml(to)} and works until ${until}. If you didn't sign up for pency.ai, you can ignore this email.
        </p>
      </div>
    `,
    });
    if (error) return { sent: false, reason: error.message };
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : "Email failed to send." };
  }
}

/** Text from a person (a name, a company) made safe to put in an email's HTML. */
function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const WORDMARK = `<p style="font-size: 20px; font-weight: 700; margin: 0 0 20px;">pency<span style="color: #00a884;">.ai</span></p>`;

/** The "Confirm your email" link a company owner gets after signing up. */
export async function sendVerifyEmail({
  to,
  name,
  url,
}: {
  to: string;
  name: string;
  url: string;
}) {
  const first = name.trim().split(/\s+/)[0] || "there";
  return getResend().emails.send({
    from: FROM,
    to,
    subject: "Confirm your email for pency.ai",
    html: `
      <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
        ${WORDMARK}
        <p style="font-size: 14px; color: #333;">Hi ${esc(first)},</p>
        <p style="font-size: 14px; color: #555;">
          Confirm this is your email address. You'll use it to sign in to pency.ai and get account updates.
        </p>
        <a
          href="${esc(url)}"
          style="display: inline-block; background: #00a884; color: #fff; font-weight: 600; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; margin: 16px 0;"
        >
          Confirm my email
        </a>
        <p style="font-size: 12px; color: #999;">If you didn't sign up for pency.ai, you can ignore this email.</p>
      </div>
    `,
  });
}

/** Tells a company's owner that someone signing up asked to join it. */
export async function sendJoinRequestEmail({
  to,
  orgName,
  requesterName,
  requesterPhone,
  teamUrl,
}: {
  to: string;
  orgName: string;
  requesterName: string;
  requesterPhone: string;
  teamUrl: string;
}) {
  return getResend().emails.send({
    from: FROM,
    to,
    subject: `${requesterName} asked to join ${orgName} on pency.ai`,
    html: `
      <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111;">
        ${WORDMARK}
        <p style="font-size: 14px; color: #555;">
          <strong>${esc(requesterName)}</strong> (${esc(requesterPhone)}) tried to sign up
          <strong>${esc(orgName)}</strong> on pency.ai and asked to join your account instead.
        </p>
        <p style="font-size: 14px; color: #555;">
          If you know them, add them from your Team page and choose what they can see, draft and approve.
          If you don't, you don't need to do anything: they can't see your books.
        </p>
        <a
          href="${esc(teamUrl)}"
          style="display: inline-block; background: #00a884; color: #fff; font-weight: 600; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; margin: 16px 0;"
        >
          Open your Team page
        </a>
      </div>
    `,
  });
}
