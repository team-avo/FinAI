import type { NextRequest } from "next/server";
import { getSessionOrg } from "@/lib/auth/session-org";
import { tallyExportFiles } from "@/lib/books/tally-export";

export const runtime = "nodejs";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The company's pency.ai books for a date range as a TallyPrime import file:
 * `?file=ledgers` (import first, under Masters) or `?file=vouchers` (then
 * under Transactions), with `from` and `to` as YYYY-MM-DD, India time.
 */
export async function GET(req: NextRequest) {
  const sess = await getSessionOrg(req);
  if (!sess) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const q = req.nextUrl.searchParams;
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  const file = q.get("file");
  if (!DAY.test(from) || !DAY.test(to) || from > to) {
    return Response.json({ error: "Give a from and to date (YYYY-MM-DD), from first." }, { status: 400 });
  }
  if (file !== "ledgers" && file !== "vouchers") {
    return Response.json({ error: "file must be ledgers or vouchers" }, { status: 400 });
  }

  const files = await tallyExportFiles(sess.orgId, from, to);
  const name =
    file === "ledgers" ? `finai-tally-1-ledgers-${from}-to-${to}.xml` : `finai-tally-2-vouchers-${from}-to-${to}.xml`;
  return new Response(file === "ledgers" ? files.ledgersXml : files.vouchersXml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
