# Invoice Edit-Before-Send Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user review a pending `invoice_send` approval as an embedded PDF and edit its Client / Amount / Description on the Approvals card, re-drawing the real Zoho Books draft in place, before approving to email the client.

**Architecture:** Editing keeps the approval `pending` and mutates the existing Zoho draft (no new status, no new queue row), so the existing atomic approve→email logic is untouched. A pure helper computes the edit from the payload; a thin tRPC mutation wires it to Zoho + DB; the card embeds the live draft PDF and offers a 3-field inline editor.

**Tech Stack:** Next.js 16 (App Router route handlers), tRPC v11, Drizzle + Postgres, Zoho Books v3 API, React (client component), Vitest, Biome.

## Global Constraints

- **Read `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md` before writing the API route** (AGENTS.md: this Next.js differs from training data). Route handlers use Web `Request`/`Response`; dynamic `params` is a `Promise` you must `await`; set `export const runtime = "nodejs"`.
- **Exactly three editable fields:** Client, Amount, Description. Nothing else (invoice #, tax, template, date, currency are Zoho's).
- **Amounts in INR.** Single line item per invoice (matches the create path).
- **Commit messages end with:** `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`
- **Branch:** `feat/invoice-edit-loop` (already created; the spec commit is on it). Never commit to `main`.
- **Spec:** `docs/superpowers/specs/2026-12-01-invoice-edit-loop-design.md`.
- **Commands:** test `pnpm test` (vitest run), typecheck `pnpm typecheck` (tsc --noEmit), lint `pnpm lint` (biome check .).
- **Test style:** this repo unit-tests pure functions and mocks only module boundaries (e.g. `vi.mock("./client")`). Do not add brittle Drizzle-chain mocks; logic lives in pure helpers that are unit-tested, and the DB/HTTP wiring is verified by typecheck + the manual end-to-end re-run in Task 8.

---

### Task 1: Zoho lib — `updateZohoDraftInvoice` + `listZohoCustomers`

**Files:**
- Modify: `src/lib/zoho/invoices.ts`
- Test: `src/lib/zoho/invoices.test.ts` (create)

**Interfaces:**
- Consumes: `zohoFetch` from `./client`; `ZohoContact`, `ZohoInvoice` from `./types`; `ZohoConnection` from `@/lib/db/schema`.
- Produces:
  - `updateZohoDraftInvoice(conn: ZohoConnection, invoiceId: string, args: UpdateDraftInvoiceArgs): Promise<ZohoInvoice>`
  - `interface UpdateDraftInvoiceArgs { customerId?: string; lines?: DraftInvoiceLine[]; notes?: string; referenceNumber?: string }`
  - `listZohoCustomers(conn: ZohoConnection): Promise<ZohoContact[]>`

- [ ] **Step 1: Write the failing test**

Create `src/lib/zoho/invoices.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ZohoConnection } from "@/lib/db/schema";

const zohoFetch = vi.fn();
vi.mock("./client", () => ({
  zohoFetch: (...a: unknown[]) => zohoFetch(...a),
  zohoFetchBinary: vi.fn(),
}));

import { listZohoCustomers, updateZohoDraftInvoice } from "./invoices";

const conn = { id: "c1" } as unknown as ZohoConnection;

afterEach(() => zohoFetch.mockReset());

describe("updateZohoDraftInvoice", () => {
  it("PUTs the new customer and single line, and returns the refreshed invoice", async () => {
    zohoFetch.mockResolvedValue({ invoice: { invoice_id: "i1", total: 30000 } });
    const out = await updateZohoDraftInvoice(conn, "i1", {
      customerId: "cust2",
      lines: [{ name: "consulting", rate: 30000 }],
    });
    expect(out.total).toBe(30000);
    const [, path, opts] = zohoFetch.mock.calls[0];
    expect(path).toBe("/invoices/i1");
    expect(opts.method).toBe("PUT");
    expect(opts.body.customer_id).toBe("cust2");
    expect(opts.body.line_items).toEqual([{ name: "consulting", description: undefined, rate: 30000, quantity: 1 }]);
  });

  it("omits customer_id and line_items when not provided", async () => {
    zohoFetch.mockResolvedValue({ invoice: { invoice_id: "i1" } });
    await updateZohoDraftInvoice(conn, "i1", { notes: "hi" });
    const [, , opts] = zohoFetch.mock.calls[0];
    expect(opts.body.customer_id).toBeUndefined();
    expect(opts.body.line_items).toBeUndefined();
    expect(opts.body.notes).toBe("hi");
  });
});

describe("listZohoCustomers", () => {
  it("returns only customer/both contacts", async () => {
    zohoFetch.mockResolvedValue({
      contacts: [
        { contact_id: "a", contact_name: "Acme", contact_type: "customer" },
        { contact_id: "b", contact_name: "Supplier", contact_type: "vendor" },
        { contact_id: "c", contact_name: "Both Co", contact_type: "both" },
      ],
    });
    const out = await listZohoCustomers(conn);
    expect(out.map((c) => c.contact_id)).toEqual(["a", "c"]);
    const [, path, opts] = zohoFetch.mock.calls[0];
    expect(path).toBe("/contacts");
    expect(opts.query).toMatchObject({ status: "active" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test src/lib/zoho/invoices.test.ts`
Expected: FAIL — `updateZohoDraftInvoice`/`listZohoCustomers` not exported.

- [ ] **Step 3: Implement the two functions**

In `src/lib/zoho/invoices.ts`, add after `createZohoDraftInvoice`:

```ts
export interface UpdateDraftInvoiceArgs {
  customerId?: string;
  lines?: DraftInvoiceLine[];
  notes?: string;
  referenceNumber?: string;
}

/**
 * Update an existing DRAFT invoice in place (the edit-before-send loop). Only
 * sends the fields provided; tax/total recalculate from the customer's Zoho
 * profile. Returns the refreshed invoice so callers can read the new total.
 */
export async function updateZohoDraftInvoice(
  conn: ZohoConnection,
  invoiceId: string,
  args: UpdateDraftInvoiceArgs,
): Promise<ZohoInvoice> {
  const data = await zohoFetch<{ invoice: ZohoInvoice }>(conn, `/invoices/${invoiceId}`, {
    method: "PUT",
    body: {
      customer_id: args.customerId,
      notes: args.notes,
      reference_number: args.referenceNumber,
      line_items: args.lines?.map((l) => ({
        name: l.name,
        description: l.description,
        rate: l.rate,
        quantity: l.quantity ?? 1,
      })),
    },
  });
  return data.invoice;
}

/** List active billable customers (customer/both) for the edit dropdown. */
export async function listZohoCustomers(conn: ZohoConnection): Promise<ZohoContact[]> {
  const data = await zohoFetch<{ contacts?: ZohoContact[] }>(conn, "/contacts", {
    query: { status: "active", per_page: 200 },
  });
  const contacts = data.contacts ?? [];
  return contacts.filter((c) => c.contact_type === "customer" || c.contact_type === "both");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test src/lib/zoho/invoices.test.ts`
Expected: PASS (5 assertions across 3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/zoho/invoices.ts src/lib/zoho/invoices.test.ts
git commit -m "feat(zoho): updateZohoDraftInvoice + listZohoCustomers

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 2: Store the line `description` on the invoice_send payload

**Files:**
- Modify: `src/lib/ai/tools/zoho-invoice.ts` (add `description` to the `enqueueApproval` payload)
- Modify: `src/lib/approvals/execute.ts` (add `description` to `invoiceSendPayloadSchema`)

**Interfaces:**
- Produces: `InvoiceSendPayload` now has `description?: string`; new drafts persist it.

Rationale: the edit loop needs the current description to prefill the field and to rebuild the single line when only the amount changes. Storing it at draft time makes the common path a pure payload read (no extra Zoho round-trip). Legacy rows without it fall back to a live read in Task 4.

- [ ] **Step 1: Add `description` to the payload written by the tool**

In `src/lib/ai/tools/zoho-invoice.ts`, inside the `enqueueApproval({ ... payload: { ... } })` object, add `description`:

```ts
        payload: {
          zohoConnectionId: conn.id,
          zohoInvoiceId: invoice.invoice_id,
          invoiceNumber: invoice.invoice_number,
          customerId: customer.contact_id,
          customerName: customer.contact_name,
          customerEmail: customer.email ?? null,
          description: input.description,
          total: invoice.total,
          whatsappTo: ctx.whatsappTo ?? null,
        },
```

- [ ] **Step 2: Add `description` to the schema**

In `src/lib/approvals/execute.ts`, in `invoiceSendPayloadSchema`, add after `customerEmail`:

```ts
  description: z.string().optional(),
```

- [ ] **Step 3: Verify nothing broke**

Run: `pnpm test && pnpm typecheck`
Expected: all existing tests pass; no type errors.

- [ ] **Step 4: Commit**

```bash
git add src/lib/ai/tools/zoho-invoice.ts src/lib/approvals/execute.ts
git commit -m "feat(invoicing): persist line description on invoice_send payload

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 3: Pure edit-resolution helper `resolveInvoiceEdit`

**Files:**
- Create: `src/lib/approvals/invoice-edit.ts`
- Test: `src/lib/approvals/invoice-edit.test.ts`

**Interfaces:**
- Consumes: `InvoiceSendPayload` from `@/lib/approvals/execute`.
- Produces:
  - `interface InvoiceEditInput { customerId?: string; amount?: number; description?: string }`
  - `interface ResolvedInvoiceEdit { customerChanged: boolean; customerId: string; description: string; amount: number; line: { name: string; rate: number } }`
  - `resolveInvoiceEdit(args: { payload: InvoiceSendPayload; input: InvoiceEditInput; fallbackDescription?: string }): ResolvedInvoiceEdit` — throws `Error` on an empty edit, non-positive amount, or a description that can't be resolved.

This is the real validation/merge logic, fully unit-tested. The mutation (Task 4) is a thin wrapper.

- [ ] **Step 1: Write the failing test**

Create `src/lib/approvals/invoice-edit.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveInvoiceEdit } from "./invoice-edit";
import type { InvoiceSendPayload } from "./execute";

const base: InvoiceSendPayload = {
  zohoConnectionId: "c1",
  zohoInvoiceId: "i1",
  invoiceNumber: "INV-000001",
  customerId: "cust1",
  customerName: "Evolution Medical",
  customerEmail: "a@b.com",
  description: "software services",
  total: 25000,
};

describe("resolveInvoiceEdit", () => {
  it("changes only the amount, keeping the stored description", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { amount: 30000 } });
    expect(r.amount).toBe(30000);
    expect(r.description).toBe("software services");
    expect(r.line).toEqual({ name: "software services", rate: 30000 });
    expect(r.customerChanged).toBe(false);
    expect(r.customerId).toBe("cust1");
  });

  it("changes the description, keeping the amount (from total)", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { description: "consulting" } });
    expect(r.line).toEqual({ name: "consulting", rate: 25000 });
  });

  it("flags a customer change", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { customerId: "cust2" } });
    expect(r.customerChanged).toBe(true);
    expect(r.customerId).toBe("cust2");
  });

  it("uses fallbackDescription when the payload has none and description isn't edited", () => {
    const { description: _d, ...noDesc } = base;
    const r = resolveInvoiceEdit({ payload: noDesc, input: { amount: 40000 }, fallbackDescription: "live desc" });
    expect(r.line).toEqual({ name: "live desc", rate: 40000 });
  });

  it("throws on an empty edit", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: {} })).toThrow(/nothing to change/i);
  });

  it("throws on a non-positive amount", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: { amount: 0 } })).toThrow(/amount/i);
  });

  it("throws when no description can be resolved", () => {
    const { description: _d, ...noDesc } = base;
    expect(() => resolveInvoiceEdit({ payload: noDesc, input: { amount: 40000 } })).toThrow(/description/i);
  });

  it("throws on a blank description edit", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: { description: "   " } })).toThrow(/description/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test src/lib/approvals/invoice-edit.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the helper**

Create `src/lib/approvals/invoice-edit.ts`:

```ts
import type { InvoiceSendPayload } from "./execute";

export interface InvoiceEditInput {
  customerId?: string;
  amount?: number;
  description?: string;
}

export interface ResolvedInvoiceEdit {
  customerChanged: boolean;
  customerId: string;
  description: string;
  amount: number;
  line: { name: string; rate: number };
}

/**
 * Merge an edit onto the current invoice_send payload and validate it. Pure:
 * no Zoho/DB calls. The mutation calls this, then applies the result to Zoho.
 *
 * - amount defaults to the payload's current total; must be > 0.
 * - description defaults to the payload's stored description, else
 *   `fallbackDescription` (read live from Zoho for legacy rows); must be non-blank.
 * - customerId defaults to the current customer; `customerChanged` tells the
 *   caller whether it must re-resolve the contact's name/email.
 */
export function resolveInvoiceEdit(args: {
  payload: InvoiceSendPayload;
  input: InvoiceEditInput;
  fallbackDescription?: string;
}): ResolvedInvoiceEdit {
  const { payload, input, fallbackDescription } = args;

  const touched =
    input.customerId !== undefined ||
    input.amount !== undefined ||
    input.description !== undefined;
  if (!touched) throw new Error("Nothing to change — provide a client, amount, or description.");

  const currentTotal = typeof payload.total === "string" ? Number(payload.total) : payload.total;
  const amount = input.amount ?? currentTotal ?? NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Amount must be a positive number.");
  }

  const rawDescription =
    input.description !== undefined
      ? input.description
      : (payload.description ?? fallbackDescription);
  const description = (rawDescription ?? "").trim();
  if (!description) throw new Error("Description can't be blank.");

  const customerId = input.customerId ?? payload.customerId ?? "";
  const customerChanged =
    input.customerId !== undefined && input.customerId !== payload.customerId;

  return {
    customerChanged,
    customerId,
    description,
    amount,
    line: { name: description, rate: amount },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test src/lib/approvals/invoice-edit.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/approvals/invoice-edit.ts src/lib/approvals/invoice-edit.test.ts
git commit -m "feat(approvals): pure resolveInvoiceEdit helper for the edit loop

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 4: tRPC `approvals.editInvoice` mutation

**Files:**
- Modify: `src/lib/trpc/routers/approvals.ts`

**Interfaces:**
- Consumes: `resolveInvoiceEdit` (Task 3); `parseInvoiceSendPayload` from `@/lib/approvals/execute`; `getFreshConnection` from `@/lib/zoho/auth`; `updateZohoDraftInvoice`, `getZohoInvoice`, `listZohoCustomers` from `@/lib/zoho/invoices`; `approvalQueue` schema; `db`.
- Produces: `approvals.editInvoice({ id, customerId?, amount?, description? }) → refreshed approvalQueue row`. Keeps `status = "pending"`.

- [ ] **Step 1: Add imports at the top of `src/lib/trpc/routers/approvals.ts`**

```ts
import { parseInvoiceSendPayload } from "@/lib/approvals/execute";
import { resolveInvoiceEdit } from "@/lib/approvals/invoice-edit";
import { getFreshConnection } from "@/lib/zoho/auth";
import {
  getZohoInvoice,
  listZohoCustomers,
  updateZohoDraftInvoice,
} from "@/lib/zoho/invoices";
```

- [ ] **Step 2: Add the mutation inside `approvalsRouter`, after `reject`**

```ts
  // Edit a pending invoice_send draft in place (client / amount / description),
  // re-drawing the real Zoho draft. Keeps the row PENDING so the existing
  // approve→email path still applies; the WHERE status='pending' guards ensure
  // an edit can never touch an invoice that was already emailed.
  editInvoice: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        customerId: z.string().optional(),
        amount: z.number().positive().optional(),
        description: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [row] = await db
        .select()
        .from(approvalQueue)
        .where(
          and(
            eq(approvalQueue.id, input.id),
            eq(approvalQueue.orgId, ctx.orgId),
            eq(approvalQueue.status, "pending"),
          ),
        );
      if (!row) throw new Error("This invoice is no longer pending — it can't be edited.");
      if (row.type !== "invoice_send") throw new Error("Only invoices can be edited this way.");

      const payload = parseInvoiceSendPayload(row);
      const conn = await getFreshConnection(payload.zohoConnectionId);

      // Legacy rows may lack the stored description; read it live only then.
      let fallbackDescription: string | undefined;
      if (!payload.description && input.description === undefined) {
        const live = await getZohoInvoice(conn, payload.zohoInvoiceId);
        fallbackDescription = live.line_items?.[0]?.name ?? live.line_items?.[0]?.description;
      }

      const resolved = resolveInvoiceEdit({ payload, input, fallbackDescription });

      // If the client changed, re-resolve its name/email from the org's contacts.
      let customerName = payload.customerName;
      let customerEmail = payload.customerEmail ?? null;
      if (resolved.customerChanged) {
        const contacts = await listZohoCustomers(conn);
        const picked = contacts.find((c) => c.contact_id === resolved.customerId);
        if (!picked) throw new Error("That client isn't in Zoho Books. Pick one from the list.");
        customerName = picked.contact_name;
        customerEmail = picked.email ?? null;
      }

      const updated = await updateZohoDraftInvoice(conn, payload.zohoInvoiceId, {
        customerId: resolved.customerChanged ? resolved.customerId : undefined,
        lines: [resolved.line],
      });

      const newPayload = {
        ...payload,
        customerId: resolved.customerId,
        customerName,
        customerEmail,
        description: resolved.description,
        total: updated.total ?? resolved.amount,
        lastEditedAt: new Date().toISOString(),
      };

      // Scope the write to a still-pending row so a concurrent approve wins.
      const [saved] = await db
        .update(approvalQueue)
        .set({ payload: newPayload as never })
        .where(
          and(
            eq(approvalQueue.id, input.id),
            eq(approvalQueue.orgId, ctx.orgId),
            eq(approvalQueue.status, "pending"),
          ),
        )
        .returning();
      if (!saved) throw new Error("This invoice was just actioned — reload the approvals list.");

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "approval:invoice_edited",
        entityType: "approval",
        entityRef: input.id,
        input: { customerId: input.customerId, amount: input.amount, description: input.description },
        output: { invoiceNumber: payload.invoiceNumber, total: newPayload.total },
      }).catch(() => {});

      return saved;
    }),
```

- [ ] **Step 3: Add `line_items` to the `ZohoInvoice` type**

`ZohoInvoice` in `src/lib/zoho/types.ts` currently has no `line_items` (confirmed), so the legacy-fallback read (`live.line_items?.[0]`) won't typecheck. Add this field to the `ZohoInvoice` interface, after `reference_number?: string;`:

```ts
  line_items?: { name?: string; description?: string; rate?: number; quantity?: number }[];
```

- [ ] **Step 4: Typecheck + lint**

Run: `pnpm typecheck && pnpm lint`
Expected: no errors. (Wiring correctness is exercised end-to-end in Task 8.)

- [ ] **Step 5: Commit**

```bash
git add src/lib/trpc/routers/approvals.ts src/lib/zoho/types.ts
git commit -m "feat(approvals): editInvoice mutation re-draws the Zoho draft in place

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 5: tRPC `zoho.listCustomers` query

**Files:**
- Modify: `src/lib/trpc/routers/zoho.ts`

**Interfaces:**
- Consumes: `findConnectionForUserOrg` from `@/lib/zoho/auth`; `listZohoCustomers` from `@/lib/zoho/invoices`.
- Produces: `zoho.listCustomers() → { id: string; name: string; email: string | null }[]`.

- [ ] **Step 1: Add imports to `src/lib/trpc/routers/zoho.ts`**

```ts
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { listZohoCustomers } from "@/lib/zoho/invoices";
```

- [ ] **Step 2: Add the query inside `zohoRouter`, after `status`**

```ts
  // Active billable customers for the invoice edit dropdown. Returns [] when
  // the org has no Zoho connection so the UI can degrade gracefully.
  listCustomers: protectedProcedure.query(async ({ ctx }) => {
    const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
    if (!conn) return [];
    const contacts = await listZohoCustomers(conn);
    return contacts.map((c) => ({ id: c.contact_id, name: c.contact_name, email: c.email ?? null }));
  }),
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/lib/trpc/routers/zoho.ts
git commit -m "feat(zoho): listCustomers query for the invoice edit dropdown

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 6: PDF route `GET /api/approvals/[id]/invoice-pdf`

**Files:**
- Create: `src/app/api/approvals/[id]/invoice-pdf/route.ts`

**Interfaces:**
- Consumes: `getSessionOrg`; `db`, `approvalQueue`; `parseInvoiceSendPayload`; `getFreshConnection`; `getZohoInvoicePdf`.
- Produces: streams the live Zoho draft PDF inline for the given approval id (org-scoped).

- [ ] **Step 1: Read the Next.js route-handler doc (AGENTS.md requirement)**

Run: `sed -n '1,60p' node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`
Confirm: Web `Request`/`Response`; `params` is a `Promise`; GET is dynamic (not cached) when it reads session/db. Mirror the existing `src/app/api/invoices/[id]/pdf/route.ts` pattern.

- [ ] **Step 2: Create the route**

Create `src/app/api/approvals/[id]/invoice-pdf/route.ts`:

```ts
import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { parseInvoiceSendPayload } from "@/lib/approvals/execute";
import { getSessionOrg } from "@/lib/auth/session-org";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { getFreshConnection } from "@/lib/zoho/auth";
import { getZohoInvoicePdf } from "@/lib/zoho/invoices";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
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
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${payload.invoiceNumber}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "Could not load the invoice PDF" }, { status: 502 });
  }
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add "src/app/api/approvals/[id]/invoice-pdf/route.ts"
git commit -m "feat(approvals): stream the live Zoho draft PDF for a pending invoice

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 7: Approvals card — embedded PDF + inline edit form

**Files:**
- Modify: `src/app/(dashboard)/approvals/page.tsx`

**Interfaces:**
- Consumes: `trpc.zoho.listCustomers`, `trpc.approvals.editInvoice`; the PDF route `/api/approvals/{id}/invoice-pdf`.
- Produces: the user-facing edit loop.

Build this as a small child component `InvoiceSendCardBody` inside the file (keeps hooks per-item and the page component readable). Use existing UI primitives: `Input`, `Button`, `Popover`/`PopoverTrigger`/`PopoverContent`, `ScrollArea`, `Label`.

- [ ] **Step 1: Add imports**

At the top of `src/app/(dashboard)/approvals/page.tsx` add:

```ts
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { ChevronsUpDown } from "lucide-react";
```

- [ ] **Step 2: Add the `InvoiceSendCardBody` component (above `ApprovalsPage`)**

```tsx
function InvoiceSendCardBody({
  id,
  payload,
}: {
  id: string;
  payload: Record<string, unknown>;
}) {
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  const [pdfKey, setPdfKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const currentTotal =
    typeof payload.total === "string" ? parseFloat(payload.total) : (payload.total as number | undefined);
  const [customerId, setCustomerId] = useState((payload.customerId as string) ?? "");
  const [customerName, setCustomerName] = useState((payload.customerName as string) ?? "");
  const [amount, setAmount] = useState(currentTotal != null ? String(currentTotal) : "");
  const [description, setDescription] = useState((payload.description as string) ?? "");
  const [custOpen, setCustOpen] = useState(false);
  const [custFilter, setCustFilter] = useState("");

  const customers = trpc.zoho.listCustomers.useQuery(undefined, { enabled: editing });

  const editInvoice = trpc.approvals.editInvoice.useMutation({
    onSuccess: () => {
      utils.approvals.list.invalidate();
      setEditing(false);
      setError(null);
      setPdfKey((k) => k + 1); // reload the PDF
    },
    onError: (e) => setError(e.message),
  });

  const filtered = (customers.data ?? []).filter((c) =>
    c.name.toLowerCase().includes(custFilter.trim().toLowerCase()),
  );

  function save() {
    const amt = parseFloat(amount);
    editInvoice.mutate({
      id,
      customerId: customerId || undefined,
      amount: Number.isFinite(amt) ? amt : undefined,
      description: description.trim() || undefined,
    });
  }

  return (
    <div className="mt-2 space-y-3">
      <div className="text-[12px] text-fg-muted space-y-0.5">
        <p>Customer: <span className="text-fg font-medium">{(payload.customerName as string) ?? "—"}</span></p>
        <p>Invoice: <span className="text-fg">{(payload.invoiceNumber as string) ?? "—"}</span></p>
        {currentTotal != null && !Number.isNaN(currentTotal) && (
          <p>Amount: <span className="text-fg font-semibold">{formatINR(currentTotal)}</span></p>
        )}
        <p className="opacity-70">
          {payload.customerEmail ? `Emails ${payload.customerEmail} on approval` : "Emails the customer on approval"}
        </p>
      </div>

      {/* Embedded live draft PDF */}
      <iframe
        key={pdfKey}
        title="Invoice preview"
        src={`/api/approvals/${id}/invoice-pdf?v=${pdfKey}`}
        className="w-full h-72 rounded-md border border-border bg-white"
      />

      {!editing ? (
        <Button size="sm" variant="ghost" className="h-7 text-[12px] gap-1" onClick={() => setEditing(true)}>
          <Edit2 className="h-3.5 w-3.5" /> Edit
        </Button>
      ) : (
        <div className="space-y-2 rounded-md border border-border p-3">
          <div className="space-y-1">
            <Label className="text-[11px]">Client</Label>
            <Popover open={custOpen} onOpenChange={setCustOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-8 w-full justify-between text-[12px] font-normal">
                  {customerName || "Select a client"}
                  <ChevronsUpDown className="h-3.5 w-3.5 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="p-0 w-[--radix-popover-trigger-width]" align="start">
                <Input
                  autoFocus
                  placeholder="Search clients…"
                  value={custFilter}
                  onChange={(e) => setCustFilter(e.target.value)}
                  className="h-8 border-0 border-b rounded-none text-[12px]"
                />
                <div className="max-h-56 overflow-y-auto">
                  {customers.isLoading && <p className="px-3 py-2 text-[12px] text-fg-muted">Loading…</p>}
                  {!customers.isLoading && filtered.length === 0 && (
                    <p className="px-3 py-2 text-[12px] text-fg-muted">No clients found.</p>
                  )}
                  {filtered.map((c) => (
                    <button
                      key={c.id}
                      className="block w-full text-left px-3 py-1.5 text-[12px] hover:bg-bg-elevated"
                      onClick={() => {
                        setCustomerId(c.id);
                        setCustomerName(c.name);
                        setCustOpen(false);
                      }}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>

          <div className="space-y-1">
            <Label className="text-[11px]">Amount (₹)</Label>
            <Input
              type="number"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="h-8 text-[12px]"
            />
          </div>

          <div className="space-y-1">
            <Label className="text-[11px]">Description</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} className="h-8 text-[12px]" />
          </div>

          {error && <p className="text-[12px] text-negative">{error}</p>}

          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" className="h-7 text-[12px]" onClick={save} disabled={editInvoice.isPending}>
              {editInvoice.isPending ? "Saving…" : "Save changes"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-[12px]"
              onClick={() => { setEditing(false); setError(null); }}
              disabled={editInvoice.isPending}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Render it for pending invoice_send items**

In the card JSX, replace the single `<PayloadSummary ... />` usage so that a **pending** `invoice_send` item renders `InvoiceSendCardBody` instead, keeping `PayloadSummary` for every other case:

```tsx
                      {item.type === "invoice_send" && item.status === "pending" ? (
                        <InvoiceSendCardBody id={item.id} payload={payload} />
                      ) : (
                        <PayloadSummary type={item.type} payload={payload} />
                      )}
```

(The existing Approve/Reject `CardContent` block below stays as-is — it already renders for any pending item.)

- [ ] **Step 4: Verify in the browser preview**

Run the dev server via the preview tool (`preview_start { name }`, add a `.claude/launch.json` dev entry if none exists), sign in, open `/approvals`. Confirm: the pending invoice shows the embedded PDF; clicking **Edit** reveals the three fields; the client dropdown lists the seeded Zoho customers. Check `read_console_messages` for errors. Do NOT approve yet (that emails a real invoice — Task 8 handles the controlled dry-run).

- [ ] **Step 5: Lint + typecheck**

Run: `pnpm lint && pnpm typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(dashboard)/approvals/page.tsx"
git commit -m "feat(approvals): embedded PDF + inline Client/Amount/Description editor

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 8: End-to-end dry-run + status update

**Files:**
- Modify: `docs/superpowers/specs/2026-12-01-invoice-edit-loop-design.md` (mark Done)
- Modify: memory `project_finai_v1_invoice_spec.md` (edit loop now built/proven)

Preconditions: `ZOHO_INVOICING_WEB=1` is set in the environment running the app; FinAI's Zoho connection points at the seeded org `60097630214`.

- [ ] **Step 1: Full suite + static checks**

Run: `pnpm test && pnpm typecheck && pnpm lint`
Expected: all green.

- [ ] **Step 2: Create a fresh draft via chat**

In the FinAI web chat: `Create an invoice for Evolution Medical for 25000 for software services`. Confirm a new pending item appears on `/approvals` with the embedded PDF.

- [ ] **Step 3: Edit it**

On the card: change **Amount** to `30000` and **Description** to `consulting retainer`, then change **Client** to another seeded customer (e.g. Healing Biologics). Save. Confirm: no error, the embedded PDF reloads showing the new client / line / total, and the card's Customer/Amount reflect the edit.

- [ ] **Step 4: Verify the Zoho draft changed**

In Zoho Books (org `60097630214`), open the draft and confirm it is still a **Draft** with the edited client, description, and amount — i.e. the edit re-drew the real draft and did not send anything.

- [ ] **Step 5: Approve and confirm delivery**

Approve the item. Confirm the invoice flips **Draft → Sent** in Zoho and the email lands at the new client's address (the seeded customers use `abhinav@advertoutdigital.com`). This repeats the proven send path, now on an edited draft.

- [ ] **Step 6: Mark status + commit**

Update the spec's **Status** to `Done (verified <date>)` and the memory file to record the edit loop as built and proven. Commit:

```bash
git add docs/superpowers/specs/2026-12-01-invoice-edit-loop-design.md
git commit -m "docs(invoicing): edit loop built and verified end-to-end

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

- [ ] **Step 7: Open the PR** (only when the user asks to push/merge) — `gh auth switch --user team-avo` first, PR body ends with the `🤖 Generated with Claude Code` line.

---

## Self-Review notes

- **Spec coverage:** updateZohoDraftInvoice + listZohoCustomers (T1) ✓; description on payload (T2) ✓; pure edit resolution incl. fallback + validation (T3) ✓; editInvoice mutation keeping status pending, customer re-resolution, concurrent-approve guard (T4) ✓; listCustomers query with []-degradation (T5) ✓; inline PDF route (T6) ✓; card embedded PDF + 3-field editor + searchable client dropdown + reload-on-save (T7) ✓; error-handling matrix covered across T4–T7 ✓; testing via pure-fn units + e2e (T1/T3 units, T8 e2e) ✓; out-of-scope untouched ✓.
- **Type consistency:** `resolveInvoiceEdit` args/return match T3 and T4 usage; `InvoiceSendPayload` gains `description?` in T2 before T3/T4 read it; `listZohoCustomers` returns `ZohoContact[]`, mapped to `{id,name,email}` only in T5; `updateZohoDraftInvoice` returns `ZohoInvoice` (reads `.total`); PDF route uses `parseInvoiceSendPayload` from T-existing execute.ts.
- **Placeholders:** none — every code step is concrete. The only conditional is T4 Step 3 (add `line_items` to `ZohoInvoice` if missing), which is a guarded, explicit fix.
