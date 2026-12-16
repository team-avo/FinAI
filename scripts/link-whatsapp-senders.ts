/**
 * One-off: move the old WHATSAPP_INVOICE_SENDERS allow-list into whatsapp_links.
 *
 * The WhatsApp bot used to treat every sender as AdvertOut and let the numbers
 * in WHATSAPP_INVOICE_SENDERS invoice. It now routes by the sender's linked
 * number, so those numbers must be linked to AdvertOut, with invoicing, before
 * the new code is deployed, or they'd get the "not linked" reply.
 *
 * Usage, against the database the bot uses:
 *   pnpm db:push                                      # creates whatsapp_links
 *   DATABASE_URL=… WHATSAPP_INVOICE_SENDERS=… pnpm whatsapp:link-senders
 *
 * Options:
 *   --org <id>       Org to link the numbers to (default "advertout").
 *   --numbers <csv>  Numbers to link instead of WHATSAPP_INVOICE_SENDERS.
 *   --dry-run        Print what would happen, change nothing.
 *
 * Safe to run again. A number already linked to the org gets invoicing; one
 * linked to another org is left alone and reported. Numbers are printed
 * masked to their last 4 digits. Numbers need their country code (+91…).
 */

import { eq } from "drizzle-orm";
import { db } from "../src/lib/db/client";
import { organizations, whatsappLinks } from "../src/lib/db/schema";
import { maskPhone, toE164 } from "../src/lib/whatsapp/join-code";
import { linkNumbersToOrg } from "../src/lib/whatsapp/sender-links";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const orgId = arg("org") ?? "advertout";
  const dryRun = process.argv.includes("--dry-run");
  const numbers = (arg("numbers") ?? process.env.WHATSAPP_INVOICE_SENDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (numbers.length === 0) {
    console.log("No numbers: WHATSAPP_INVOICE_SENDERS is empty and --numbers wasn't given.");
    return;
  }

  const [org] = await db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org) throw new Error(`No org with id "${orgId}"`);

  if (dryRun) {
    console.log(`Dry run: would link ${numbers.length} number(s) to ${org.name} with invoicing:`);
    for (const n of numbers) {
      const phone = toE164(n);
      if (!phone) {
        console.log(`  skip  ${maskPhone(n)} (not a full number with country code)`);
        continue;
      }
      const [existing] = await db
        .select({ orgId: whatsappLinks.orgId })
        .from(whatsappLinks)
        .where(eq(whatsappLinks.phone, phone))
        .limit(1);
      const what = !existing
        ? "link"
        : existing.orgId === orgId
          ? "update"
          : "skip (linked to another org)";
      console.log(`  ${what}  ${maskPhone(phone)}`);
    }
    return;
  }

  const report = await linkNumbersToOrg({
    orgId,
    numbers,
    canInvoice: true,
    linkedBy: "script:link-whatsapp-senders",
  });
  for (const p of report.linked) console.log(`  linked   ${maskPhone(p)}`);
  for (const p of report.updated) console.log(`  updated  ${maskPhone(p)}`);
  for (const s of report.skipped) {
    const why =
      s.reason === "invalid" ? "not a full number with country code" : "linked to another org";
    console.log(`  skipped  ${maskPhone(s.input)} (${why})`);
  }
  console.log(
    `Done: ${report.linked.length} linked, ${report.updated.length} updated, ${report.skipped.length} skipped, in ${org.name}.`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
