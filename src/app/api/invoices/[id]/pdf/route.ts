import { NextRequest, NextResponse } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import type { DocumentProps } from "@react-pdf/renderer";
import { db } from "@/lib/db/client";
import { invoices, invoiceLines, organizations } from "@/lib/db/schema";
import { and, eq, asc } from "drizzle-orm";
import { InvoicePDF } from "@/lib/pdf/invoice-template";
import { getSessionOrg } from "@/lib/auth/session-org";
import { zohoBooks } from "@/lib/books";
import { isZohoNotFound } from "@/lib/zoho/books-connection";
import { getZohoInvoicePdf } from "@/lib/zoho/invoices";

export const runtime = "nodejs";

/** A safe file name from the invoice number the page passes, e.g. "INV-000014.pdf". */
function fileName(name: string | null, fallback: string): string {
  const clean = (name ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${(clean || fallback).slice(0, 60)}.pdf`;
}

function pdfResponse(bytes: Buffer | Uint8Array, name: string, download: boolean) {
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

/**
 * The invoice as a PDF, from the same books as the portal's Invoices page:
 * Zoho Books' own PDF when the business has connected it, else one pency.ai draws
 * from its records. `?download=1` saves it instead of opening it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sess = await getSessionOrg(req);
  if (!sess) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const ORG_ID = sess.orgId;
  const download = req.nextUrl.searchParams.get("download") === "1";
  const name = req.nextUrl.searchParams.get("name");

  const conn = await zohoBooks(sess.userId, ORG_ID);
  if (conn) {
    // Zoho invoice ids are digits; anything else can't be one of theirs.
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    try {
      const pdf = await getZohoInvoicePdf(conn, id);
      return pdfResponse(pdf, fileName(name, `invoice-${id}`), download);
    } catch (err) {
      if (isZohoNotFound(err)) {
        return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
      }
      console.error("[invoice-pdf] Zoho didn't return the PDF:", err);
      return NextResponse.json(
        { error: "Zoho Books didn't send the PDF. Try again in a minute." },
        { status: 502 },
      );
    }
  }

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, ORG_ID)))
    .limit(1);

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  const lines = await db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(asc(invoiceLines.sortOrder));

  const [org] = await db
    .select({
      name: organizations.name,
      gstin: organizations.gstin,
      address: organizations.address,
      email: organizations.email,
      phone: organizations.phone,
    })
    .from(organizations)
    .where(eq(organizations.id, ORG_ID))
    .limit(1);

  const pdfBuffer = await renderToBuffer(
    createElement(InvoicePDF, {
      invoice,
      lines,
      org: org ?? { name: "AdvertOut" },
    }) as ReactElement<DocumentProps>,
  );

  return pdfResponse(pdfBuffer, fileName(invoice.number, "invoice"), download);
}
