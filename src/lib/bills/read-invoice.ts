import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { anthropic, FINAI_MODEL } from "@/lib/ai/claude";
import { type PurchaseInvoice, purchaseInvoiceSchema } from "./invoice";

/**
 * Read a vendor invoice with Claude: a PDF or photo attached to a forwarded
 * email, or the email's own text when the invoice is in the body. Returns the
 * fields as printed; the GST maths is checked afterwards, in code
 * (./invoice checkPurchaseInvoice).
 */

export const INVOICE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type InvoiceImageType = (typeof INVOICE_IMAGE_TYPES)[number];

export function isReadableInvoiceFile(type: string): boolean {
  return type === "application/pdf" || (INVOICE_IMAGE_TYPES as readonly string[]).includes(type);
}

const SYSTEM = `You read purchase invoices for an Indian business's bookkeeping. Copy what is printed; never work out a value that isn't on the invoice. When a field isn't there, use null (or 0 for tax amounts).
Group the items by GST rate: one line per rate, with that rate's total taxable value. A rate is the full GST (CGST + SGST together, or IGST), so 9% CGST + 9% SGST is 18.
Amounts are numbers without currency symbols or commas.`;

export class InvoiceReadError extends Error {
  override name = "InvoiceReadError";
}

export async function readPurchaseInvoice(args: {
  /** The invoice file; leave out to read the email text instead. */
  file?: { data: Buffer; type: string };
  /** The email's subject, original sender and (without a file) its text. */
  emailContext: string;
  /** The business's expense accounts in Zoho, so the model picks a real one. */
  expenseAccounts?: string[];
}): Promise<PurchaseInvoice> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (args.file?.type === "application/pdf") {
    content.push({
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: args.file.data.toString("base64"),
      },
    });
  } else if (args.file) {
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: args.file.type as InvoiceImageType,
        data: args.file.data.toString("base64"),
      },
    });
  }

  const accounts = args.expenseAccounts?.length
    ? `For expenseAccount, pick the one account this purchase belongs to from: ${args.expenseAccounts.join("; ")}.`
    : "For expenseAccount, give a short category such as 'Software subscriptions' or 'Rent'.";
  content.push({
    type: "text",
    text: [
      args.file
        ? "This invoice was forwarded to the business's bills inbox. Read it."
        : "This email was forwarded to the business's bills inbox. If it contains an invoice, read it.",
      accounts,
      "",
      args.emailContext,
    ].join("\n"),
  });

  const response = await anthropic().beta.messages.parse({
    model: FINAI_MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    messages: [{ role: "user", content }],
    output_config: { effort: "medium", format: betaZodOutputFormat(purchaseInvoiceSchema) },
    // If a safety classifier declines, Anthropic re-runs the request on a
    // suitable fallback model instead of stopping.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  if (response.stop_reason === "refusal") {
    throw new InvoiceReadError("Claude declined to read this invoice.");
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new InvoiceReadError("Claude's reading of the invoice was incomplete.");
  }
  return response.parsed_output;
}
