import { createHash } from "node:crypto";
import { and, desc, eq, gte, lt, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  type BankStatementUpload,
  bankStatementUploads,
  type LockedStatementFile,
  lockedStatementFiles,
} from "@/lib/db/schema";
import { formatRange } from "./periods";
import { type ParsedStatement, parseStatementSheet } from "./statement";
import { type PdfResult, readStatementPdf } from "./statement-pdf";

/**
 * A statement file sent on WhatsApp: what kind of file it is, reading it, and
 * keeping what was read until it's imported into Zoho Books.
 */

export type StatementFileKind = "sheet" | "pdf";

const SHEET_TYPES = new Set([
  "text/csv",
  "application/csv",
  "text/comma-separated-values",
  "text/tab-separated-values",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Whether FinAI can read this file as a statement, from its type or name. */
export function statementFileKind(mimeType: string, fileName = ""): StatementFileKind | null {
  const type = mimeType.toLowerCase().split(";")[0].trim();
  if (type === "application/pdf" || /\.pdf$/i.test(fileName)) return "pdf";
  if (SHEET_TYPES.has(type) || /\.(xlsx|xls|csv|tsv|txt)$/i.test(fileName)) return "sheet";
  return null;
}

export type ReadResult = PdfResult;

/** Read a statement file. A password-locked PDF is opened with `password` first. */
export function readStatementFile(
  kind: StatementFileKind,
  buffer: Buffer,
  today: string,
  password?: string,
): Promise<ReadResult> {
  return kind === "pdf"
    ? readStatementPdf(buffer, today, password)
    : Promise.resolve(parseStatementSheet(buffer, today));
}

const rupees = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, "")}`;

/** One line on what was read, for the sender and for Claude. */
export function describeStatement(
  s: Pick<ParsedStatement, "lines" | "from" | "to" | "accountLast4" | "balanceCheck">,
): string {
  let paiseIn = 0;
  let paiseOut = 0;
  for (const l of s.lines) {
    if (l.direction === "in") paiseIn += Math.round(l.amount * 100);
    else paiseOut += Math.round(l.amount * 100);
  }
  const parts = [
    `${s.lines.length} transaction${s.lines.length === 1 ? "" : "s"} from ${formatRange({ from: s.from, to: s.to })}`,
    `${rupees(paiseIn / 100)} in and ${rupees(paiseOut / 100)} out`,
  ];
  if (s.accountLast4) parts.push(`account number ending ${s.accountLast4}`);
  parts.push(
    s.balanceCheck === "ok"
      ? "the running balances add up"
      : "the statement prints no running balance, so the lines couldn't be double-checked",
  );
  return parts.join("; ");
}

export const fileSha256 = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");

/**
 * Keep a statement until it's imported. Sending the same file again returns
 * the earlier upload, so it's never imported twice.
 */
export async function saveStatementUpload(args: {
  orgId: string;
  sender: string;
  fileName: string;
  sha256: string;
  statement: ParsedStatement;
}): Promise<BankStatementUpload> {
  const [earlier] = await db
    .select()
    .from(bankStatementUploads)
    .where(
      and(
        eq(bankStatementUploads.orgId, args.orgId),
        eq(bankStatementUploads.fileSha256, args.sha256),
      ),
    )
    .orderBy(desc(bankStatementUploads.createdAt))
    .limit(1);
  if (earlier) return earlier;

  const { statement: s } = args;
  const [row] = await db
    .insert(bankStatementUploads)
    .values({
      orgId: args.orgId,
      sender: args.sender,
      fileName: args.fileName.slice(0, 255),
      fileSha256: args.sha256,
      dateFrom: s.from,
      dateTo: s.to,
      accountLast4: s.accountLast4 ?? null,
      balanceCheck: s.balanceCheck,
      lines: s.lines,
    })
    .returning();
  return row;
}

/** How long a statement waits to be imported before FinAI forgets it was asked. */
const UPLOAD_WAITS_MS = 7 * 24 * 60 * 60 * 1000;

/** The upload to import: the one named, or the sender's latest that's waiting. */
export async function findStatementUpload(args: {
  orgId: string;
  sender?: string;
  uploadId?: string;
  now?: Date;
}): Promise<BankStatementUpload | null> {
  if (args.uploadId) {
    const [row] = await db
      .select()
      .from(bankStatementUploads)
      .where(
        and(eq(bankStatementUploads.orgId, args.orgId), eq(bankStatementUploads.id, args.uploadId)),
      )
      .limit(1);
    return row ?? null;
  }
  if (!args.sender) return null;
  const since = new Date((args.now ?? new Date()).getTime() - UPLOAD_WAITS_MS);
  const [row] = await db
    .select()
    .from(bankStatementUploads)
    .where(
      and(
        eq(bankStatementUploads.orgId, args.orgId),
        eq(bankStatementUploads.sender, args.sender),
        eq(bankStatementUploads.status, "ready"),
        gte(bankStatementUploads.createdAt, since),
      ),
    )
    .orderBy(desc(bankStatementUploads.createdAt))
    .limit(1);
  return row ?? null;
}

/** How long a locked PDF waits for its password. */
export const LOCKED_FILE_WAIT_MS = 60 * 60 * 1000;
const LOCKED_FILE_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Keep a password-locked PDF, still encrypted, until the sender replies with
 * the password. A newer locked file from the same number replaces it, and
 * anything older than a day is cleared out.
 */
export async function saveLockedStatement(args: {
  orgId: string;
  sender: string;
  fileName: string;
  file: Buffer;
  caption?: string;
  now?: Date;
}): Promise<LockedStatementFile> {
  const now = args.now ?? new Date();
  await db
    .delete(lockedStatementFiles)
    .where(
      or(
        and(
          eq(lockedStatementFiles.orgId, args.orgId),
          eq(lockedStatementFiles.sender, args.sender),
        ),
        lt(lockedStatementFiles.createdAt, new Date(now.getTime() - LOCKED_FILE_KEEP_MS)),
      ),
    );
  const [row] = await db
    .insert(lockedStatementFiles)
    .values({
      orgId: args.orgId,
      sender: args.sender,
      fileName: args.fileName.slice(0, 255),
      fileSha256: fileSha256(args.file),
      file: args.file,
      caption: args.caption?.trim() || null,
      createdAt: now,
    })
    .returning();
  return row;
}

/** The locked PDF this number sent within the last hour, waiting for its password. */
export async function findLockedStatement(args: {
  orgId: string;
  sender: string;
  now?: Date;
}): Promise<LockedStatementFile | null> {
  const since = new Date((args.now ?? new Date()).getTime() - LOCKED_FILE_WAIT_MS);
  const [row] = await db
    .select()
    .from(lockedStatementFiles)
    .where(
      and(
        eq(lockedStatementFiles.orgId, args.orgId),
        eq(lockedStatementFiles.sender, args.sender),
        gte(lockedStatementFiles.createdAt, since),
      ),
    )
    .orderBy(desc(lockedStatementFiles.createdAt))
    .limit(1);
  return row ?? null;
}

export async function dropLockedStatement(id: string): Promise<void> {
  await db.delete(lockedStatementFiles).where(eq(lockedStatementFiles.id, id));
}
