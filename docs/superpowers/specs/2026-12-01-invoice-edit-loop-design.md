# Invoice edit-before-send loop — design

**Date:** 2026-12-01
**Status:** Approved for implementation
**Context:** Closes the last gap in the Khush-approved V1 invoice-by-chat spec
(`memory/project_finai_v1_invoice_spec.md`). The core pipeline (chat → Zoho draft →
approve → email client) is built and proven end-to-end (INV-000001 landed in
`abhinav@advertoutdigital.com` on 2026-12-01). The missing piece is letting the
user **edit the draft before approving** and have FinAI re-draw the real Zoho draft.

## Goal

On the web Approvals tab, a pending `invoice_send` item can be reviewed as a PDF and
**edited** — Client, Amount, Description (exactly these three, per Khush) — with the
edit updating the real Zoho Books draft in place, then approved to email the client.

## Core principle

**Editing keeps the approval `pending` and mutates the existing Zoho draft in place.**
No new approval status, no new queue row. This keeps the existing atomic
"claim `pending` → email → mark `approved`" logic in `approvals.approve` untouched,
and guarantees an edit can never alter an invoice that has already been emailed
(the edit mutation claims `WHERE status = 'pending'`).

The half-built `editedPayload → "edited"` branch in `approvals.approve` is **not**
used by this feature and is left as-is (out of scope to remove).

### Payload gains a `description` field

The `invoice_send` payload today stores `customerId/Name/Email`, `invoiceNumber`,
`total`, `zohoInvoiceId`, `zohoConnectionId`, `whatsappTo` — but **not the line
description**. The edit loop needs it to prefill the Description input and to rebuild
the single line when only the amount changes.

Fix: write `description` into the payload at draft time (`buildDraftZohoInvoice`) and
add it (optional) to `invoiceSendPayloadSchema` in `src/lib/approvals/execute.ts`.
For any pre-existing row lacking it (none in prod but our test INV-000001), the edit
mutation falls back to reading the current description off the live Zoho invoice. This
makes the common path a pure payload read with no extra Zoho round-trip.

## Data flow

```
Pending invoice_send card (approvals/page.tsx)
  ├─ Embedded PDF preview: <iframe src="/api/approvals/[id]/invoice-pdf?v={key}">
  ├─ [Edit] toggles an inline form:
  │     Client  — searchable dropdown (zoho.listCustomers)
  │     Amount  — number input (INR)
  │     Description — text input
  │     [Save] → approvals.editInvoice({ id, customerId?, amount?, description? })
  │         1. claim/guard: row must be org-scoped, type invoice_send, status pending
  │         2. resolve new customer (if customerId changed) → name + email
  │         3. updateZohoDraftInvoice(conn, zohoInvoiceId, { customerId, lines:[{name:description, rate:amount}] })
  │         4. re-read invoice → refreshed total
  │         5. update approval.payload (customerId/Name/Email, total, lastEditedAt); status stays pending
  │         6. return refreshed row
  │     [Cancel] discards, no server call
  │     on Save success: invalidate list + bump iframe key → PDF reloads
  └─ [Approve] / [Reject] — unchanged. Approve emails the now-edited draft to the client.
```

## Components

### 1. `src/lib/zoho/invoices.ts` (add two functions)

- `updateZohoDraftInvoice(conn, invoiceId, args: UpdateDraftInvoiceArgs): Promise<ZohoInvoice>`
  - `PUT /invoices/{invoiceId}` with `customer_id` and/or `line_items`.
  - Single line item matching the create shape: `{ name: description, rate: amount, quantity: 1 }`.
  - Returns the refreshed `ZohoInvoice` (so the caller reads the recomputed `total`;
    tax recalculates from the customer's Zoho profile).
- `listZohoCustomers(conn): Promise<ZohoContact[]>`
  - `GET /contacts?status=active`, filtered to `contact_type` `customer` or `both`
    (same filter as `searchZohoCustomers`). Used to populate the dropdown.

### 2. `GET /api/approvals/[id]/invoice-pdf` (new route handler)

- `runtime = "nodejs"`. Auth via `getSessionOrg(req)` → 401 if none.
- Load the approval row scoped to `ctx.orgId`; 404 if missing or `type !== "invoice_send"`.
- `parseInvoiceSendPayload(row)` → `getFreshConnection(zohoConnectionId)` →
  `getZohoInvoicePdf(conn, zohoInvoiceId)`.
- Stream the bytes with `Content-Type: application/pdf` and
  `Content-Disposition: inline` (so it renders in the iframe, not downloads).
- Zoho/stream failure → 502.
- Read `node_modules/next/dist/docs/01-app` route-handler guide first (AGENTS.md).

### 3. tRPC `approvals.editInvoice` (new mutation in `src/lib/trpc/routers/approvals.ts`)

- Input: `{ id: string, customerId?: string, amount?: number (positive), description?: string }`.
  At least one of the three editable fields present.
- Guard: `SELECT` the row `WHERE id AND orgId=ctx.orgId AND status='pending'`;
  throw if not found / not `invoice_send`.
- Resolve connection via `getFreshConnection(payload.zohoConnectionId)`.
- If `customerId` provided and changed: look it up (via `listZohoCustomers` match or a
  `getZohoContact`) to get `contact_name` + `email`; throw a clear error if not found.
- Compute the new line from the effective `{ description, amount }`: for any field not
  being edited, fall back to the current payload value (`description` now stored on the
  payload; `amount` ≈ payload `total`). If `description` is absent (legacy row), read it
  from the live Zoho invoice before updating.
- `updateZohoDraftInvoice(...)` → re-read / use returned invoice for `total`.
- `db.update(approvalQueue)` set `payload` to the merged payload (new customer*, total,
  `lastEditedAt`); **status unchanged (`pending`)**. Scope the update
  `WHERE id AND orgId AND status='pending'` so a concurrent approve wins cleanly.
- `logActivity` the edit. Return the refreshed row.

### 4. tRPC `zoho.listCustomers` (new query)

- Org-scoped; resolve connection like the tool (`findConnectionForUserOrg(ctx.userId, ctx.orgId)`).
- Return `listZohoCustomers(conn)` mapped to `{ id, name, email }[]`.
- If no connection, return `[]` (card falls back to a disabled client field).
- Lives in a `zoho` router (create it if none exists) wired into the app router.

### 5. `src/app/(dashboard)/approvals/page.tsx` (UI)

- For `type === "invoice_send"` **pending** items:
  - Embedded PDF `<iframe>` pointing at the new route, keyed by a per-item `pdfKey`
    state bumped on successful edit (cache-bust so the PDF reflects the edit).
  - An **Edit** button (the already-imported `Edit2` icon) toggles an inline form:
    - **Client**: searchable select — a filter text input over `zoho.listCustomers`
      results; disabled with the current client shown if the list failed/empty.
    - **Amount**: number input, prefilled from payload `total`.
    - **Description**: text input, prefilled from the payload `description` (legacy rows
      without it show a placeholder; the mutation reads live Zoho as fallback on save).
    - **Save** (calls `editInvoice`, shows pending state, surfaces errors inline) / **Cancel**.
  - Keep Approve / Reject exactly as now.
- Only these three inputs exist → the "exactly three editable fields" rule is enforced by construction.
- Other approval types (`expense_record`, `receipt_categorize`) render unchanged.

## Error handling

| Failure | Behavior |
|---|---|
| Edit after approval/email | `WHERE status='pending'` guard → mutation throws "no longer pending"; no Zoho change |
| Zoho draft update fails | Mutation throws; draft + payload unchanged; card shows error; item stays approvable |
| Unknown / ambiguous new customer | Mutation throws a clear message; no change (dropdown normally prevents this) |
| `zoho.listCustomers` fails | Client dropdown disabled, current client shown; amount + description still editable |
| PDF route failure | iframe shows a "couldn't load preview" fallback; Approve/Reject still work |

## Testing (Vitest, follow existing patterns)

- `updateZohoDraftInvoice`, `listZohoCustomers` — mocked `zohoFetch`, assert request shape + parsing.
- `editInvoice`:
  - updates the Zoho draft and merges payload, **keeps status `pending`**, refreshes `total`.
  - rejects a non-`pending` row (already approved) without calling Zoho.
  - rejects an unknown `customerId`.
  - a field left unset falls back to the current value (no accidental blanking of the line).
- No live Zoho calls in tests; manual end-to-end re-run against org `60097630214` after build.

## Out of scope (unchanged)

- The local-DB `createInvoice` tool and the non-Zoho chat tools.
- WhatsApp delivery of the edited draft.
- Editing invoice number, tax, template, date, or currency (all owned by Zoho).
- Conversational ("change amount to 30000") editing in chat — card-only for V1.
