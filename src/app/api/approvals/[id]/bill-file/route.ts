import { and, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { getSessionOrg } from "@/lib/auth/session-org";
import { parseBillPayload } from "@/lib/bills/record";
import { db } from "@/lib/db/client";
import { approvalQueue, inboundBillEmails } from "@/lib/db/schema";

export const runtime = "nodejs";

/**
 * The vendor's invoice file behind a forwarded-invoice approval, for the
 * Approvals page. Kept only until someone answers, so a decided one is gone.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sess = await getSessionOrg(req);
  if (!sess) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [row] = await db
    .select()
    .from(approvalQueue)
    .where(and(eq(approvalQueue.id, id), eq(approvalQueue.orgId, sess.orgId)))
    .limit(1);
  if (!row || row.type !== "bill_record") {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  const [file] = await db
    .select({
      data: inboundBillEmails.fileData,
      name: inboundBillEmails.fileName,
      type: inboundBillEmails.fileType,
    })
    .from(inboundBillEmails)
    .where(
      and(
        eq(inboundBillEmails.id, parseBillPayload(row).inboundEmailId),
        eq(inboundBillEmails.orgId, sess.orgId),
      ),
    )
    .limit(1);
  if (!file?.data || !file.type) {
    return NextResponse.json({ error: "The invoice file is no longer kept" }, { status: 404 });
  }

  const safeName = (file.name ?? "invoice").replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.type,
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
