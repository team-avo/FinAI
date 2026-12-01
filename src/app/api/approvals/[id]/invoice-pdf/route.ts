import { and, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { parseInvoiceSendPayload } from "@/lib/approvals/execute";
import { getSessionOrg } from "@/lib/auth/session-org";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { getFreshConnection } from "@/lib/zoho/auth";
import { getZohoInvoicePdf } from "@/lib/zoho/invoices";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sess = await getSessionOrg(req);
  if (!sess) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [row] = await db
    .select()
    .from(approvalQueue)
    .where(and(eq(approvalQueue.id, id), eq(approvalQueue.orgId, sess.orgId)))
    .limit(1);

  if (!row || row.type !== "invoice_send") {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  try {
    const payload = parseInvoiceSendPayload(row);
    const conn = await getFreshConnection(payload.zohoConnectionId);
    const pdf = await getZohoInvoicePdf(conn, payload.zohoInvoiceId);
    const safeName = (payload.invoiceNumber ?? "invoice").replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error(`[invoice-pdf] approval ${id} failed:`, err);
    return NextResponse.json({ error: "Could not load the invoice PDF" }, { status: 502 });
  }
}
