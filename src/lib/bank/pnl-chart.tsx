import { ImageResponse } from "next/og";
import type { BankPnL, PnLLine } from "./pnl";
import { UNSORTED } from "./pnl";
import { rupees } from "./report";

/**
 * The bank P&L as a picture for WhatsApp, in FinAI's colours. A dark band leads
 * with the net figure and money in against money out on one scale, so the part
 * kept (or the shortfall) shows as a gap. Below it, where the money went (one
 * bar split by category, with a row per category) and where it came from. The
 * figures are the same as the text reply.
 */

const WIDTH = 1080;
const PAD = 56;
const MAX_OUT_ROWS = 6;
const MAX_IN_ROWS = 4;

// FinAI brand colours, from the landing page.
const INK = "#0B0714";
const INK_FG = "#F3EEFC";
const INK_MUTED = "#C3B6E0";
const INK_TRACK = "#221838";
const MINT_ON_INK = "#49E8AB";
const VIOLET_ON_INK = "#B45CFF";
const ROSE_ON_INK = "#FB7185";
const PAGE = "#F7F3FF";
const CARD = "#FFFFFF";
const CARD_LINE = "#EBE2FB";
const FG = "#190E30";
const MUTED = "#574C74";
const FAINT = "#8E84AC";
const MINT = "#0E9E73";
const MINT_TRACK = "#E2F5EE";

/**
 * Category colours, FinAI violet first. In this order neighbouring segments
 * pass the colour-blindness checks; every segment also has a labelled row,
 * which covers the lighter colours' low contrast on white.
 */
const CATEGORY_COLORS = ["#8B3DFF", "#F47230", "#00B894", "#F2A600", "#EE7FAC", "#257DE0"];
const UNSORTED_COLOR = "#A59DB8";
const OTHER_COLOR = "#D9D3E5";

export interface ChartRow {
  name: string;
  amount: number;
  /** Share of the section's total, 0–100. */
  share: number;
  unsorted: boolean;
  /** The smaller lines folded together. */
  other: boolean;
}

/**
 * The rows for one section: the biggest `max` lines, and the rest folded into
 * "Everything else", with each one's share of the total.
 */
export function chartRows(lines: PnLLine[], max: number): ChartRow[] {
  const total = lines.reduce((s, l) => s + l.amount, 0);
  if (!total) return [];
  const shown = lines.length > max ? lines.slice(0, max - 1) : lines;
  const rest = lines.slice(shown.length);
  const rows = shown.map((l) => ({
    name: l.name === UNSORTED ? "Unsorted (not categorised yet)" : l.name,
    amount: l.amount,
    unsorted: l.name === UNSORTED,
    other: false,
  }));
  if (rest.length) {
    rows.push({
      name: `Everything else (${rest.length})`,
      amount: rest.reduce((s, l) => s + l.amount, 0),
      unsorted: false,
      other: true,
    });
  }
  return rows.map((r) => ({ ...r, share: (r.amount / total) * 100 }));
}

/** Each row's colour: the category colours in order, grey for unsorted and for everything else. */
export function withColors(rows: ChartRow[]): (ChartRow & { color: string })[] {
  let next = 0;
  return rows.map((r) => ({
    ...r,
    color: r.unsorted
      ? UNSORTED_COLOR
      : r.other
        ? OTHER_COLOR
        : CATEGORY_COLORS[next++ % CATEGORY_COLORS.length],
  }));
}

function percent(share: number): string {
  if (share > 0 && share < 1) return "<1%";
  return `${Math.round(share)}%`;
}

/** The line under money in and money out. */
export function keptLine(pnl: Pick<BankPnL, "moneyIn" | "net">): string {
  if (pnl.net < 0) return `${rupees(-pnl.net)} more went out than came in.`;
  if (!pnl.moneyIn) return "No money came in or went out.";
  const kept = (pnl.net / pnl.moneyIn) * 100;
  if (kept > 0 && kept < 1) return "You kept less than 1% of the money that came in.";
  return `You kept ${Math.round(kept)}% of the money that came in.`;
}

// ---- Header band --------------------------------------------------------

const HEADER_H = 552;
const METER_LABEL = 170;
const METER_AMOUNT = 250;
const METER_TRACK = WIDTH - PAD * 2 - METER_LABEL - METER_AMOUNT;
const METER_ROW = 54;

/**
 * One bar of money in or out, on the scale of the larger of the two. `gap` is
 * drawn after it, lighter: what was kept (on money out) or the shortfall (on
 * money in).
 */
function MeterRow(props: {
  label: string;
  amount: number;
  scale: number;
  color: string;
  gap?: { amount: number; color: string; text: string; label: string };
}) {
  const w = (n: number) => (props.scale ? (METER_TRACK * n) / props.scale : 0);
  const bar = props.amount > 0 ? Math.max(10, w(props.amount)) : 0;
  const gap = props.gap && props.gap.amount > 0 ? Math.max(6, w(props.gap.amount)) : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", height: METER_ROW }}>
      <div style={{ display: "flex", width: METER_LABEL, fontSize: 27, color: INK_MUTED }}>
        {props.label}
      </div>
      <div
        style={{
          display: "flex",
          width: METER_TRACK,
          height: 26,
          borderRadius: 13,
          backgroundColor: INK_TRACK,
          overflow: "hidden",
        }}
      >
        {bar ? (
          <div
            style={{
              display: "flex",
              width: bar,
              height: 26,
              borderRadius: 13,
              backgroundColor: props.color,
            }}
          />
        ) : null}
        {gap ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: Math.min(gap, METER_TRACK - bar - (bar ? 4 : 0)),
              height: 26,
              marginLeft: bar ? 4 : 0,
              borderRadius: 13,
              backgroundColor: props.gap?.color,
              fontSize: 18,
              color: props.gap?.text,
            }}
          >
            {gap >= 120 ? props.gap?.label : ""}
          </div>
        ) : null}
      </div>
      <div
        style={{
          display: "flex",
          width: METER_AMOUNT,
          justifyContent: "flex-end",
          fontSize: 32,
          color: INK_FG,
        }}
      >
        {rupees(props.amount)}
      </div>
    </div>
  );
}

function Header(props: { pnl: BankPnL; periodLabel: string; accountName?: string }) {
  const { pnl } = props;
  const profit = pnl.net >= 0;
  const scale = Math.max(pnl.moneyIn, pnl.moneyOut);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: HEADER_H,
        padding: `48px ${PAD}px 0`,
        backgroundColor: INK,
        backgroundImage:
          "radial-gradient(circle at 92% 0%, rgba(139,61,255,0.55) 0%, rgba(139,61,255,0) 58%)",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          height: 60,
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <div
            style={{
              display: "flex",
              width: 54,
              height: 54,
              borderRadius: 17,
              alignItems: "center",
              justifyContent: "center",
              backgroundImage: "linear-gradient(145deg, #B45CFF, #8B3DFF)",
              fontSize: 25,
              color: "#FFFFFF",
            }}
          >
            Fi
          </div>
          <div style={{ display: "flex", fontSize: 34, color: INK_FG, marginLeft: 16 }}>FinAI</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
          <div
            style={{
              display: "flex",
              maxWidth: 600,
              fontSize: 27,
              color: INK_FG,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {props.accountName ?? "All accounts"}
          </div>
          <div style={{ display: "flex", fontSize: 25, color: INK_MUTED, marginTop: 4 }}>
            {props.periodLabel}
          </div>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          fontSize: 30,
          marginTop: 48,
          height: 40,
          color: profit ? MINT_ON_INK : ROSE_ON_INK,
        }}
      >
        {profit ? "Net profit" : "Net loss"}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          fontSize: 104,
          letterSpacing: -3,
          height: 118,
          color: INK_FG,
        }}
      >
        {rupees(Math.abs(pnl.net))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", marginTop: 22 }}>
        <MeterRow
          label="Money in"
          amount={pnl.moneyIn}
          scale={scale}
          color={MINT_ON_INK}
          gap={
            profit
              ? undefined
              : {
                  amount: -pnl.net,
                  color: "rgba(251,113,133,0.35)",
                  text: ROSE_ON_INK,
                  label: "shortfall",
                }
          }
        />
        <MeterRow
          label="Money out"
          amount={pnl.moneyOut}
          scale={scale}
          color={VIOLET_ON_INK}
          gap={
            profit
              ? {
                  amount: pnl.net,
                  color: "rgba(73,232,171,0.28)",
                  text: MINT_ON_INK,
                  label: "kept",
                }
              : undefined
          }
        />
      </div>
      <div style={{ display: "flex", fontSize: 27, color: INK_MUTED, marginTop: 20 }}>
        {keptLine(pnl)}
      </div>
    </div>
  );
}

// ---- Sections -----------------------------------------------------------

const BODY_PAD = 40;
const CARD_PAD = 36;
const CARD_INNER = WIDTH - BODY_PAD * 2 - CARD_PAD * 2 - 2;
const CARD_GAP = 24;
const TITLE_H = 46;
const SPLIT_H = 34;
const OUT_ROW = 62;
const IN_ROW = 88;
const NOTE_ROW = 42;

function CardTitle(props: { title: string; total: number }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        height: TITLE_H,
      }}
    >
      <div style={{ display: "flex", fontSize: 34, color: FG }}>{props.title}</div>
      <div style={{ display: "flex", fontSize: 30, color: MUTED }}>{rupees(props.total)}</div>
    </div>
  );
}

function RowText(props: { name: string; share: number; amount: number }) {
  return (
    <div style={{ display: "flex", flexGrow: 1, alignItems: "center" }}>
      <div
        style={{
          display: "flex",
          flexGrow: 1,
          flexBasis: 0,
          fontSize: 29,
          color: FG,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {props.name}
      </div>
      <div
        style={{
          display: "flex",
          width: 96,
          justifyContent: "flex-end",
          fontSize: 27,
          color: FAINT,
        }}
      >
        {percent(props.share)}
      </div>
      <div
        style={{ display: "flex", width: 230, justifyContent: "flex-end", fontSize: 29, color: FG }}
      >
        {rupees(props.amount)}
      </div>
    </div>
  );
}

const cardStyle = {
  display: "flex",
  flexDirection: "column",
  backgroundColor: CARD,
  border: `1px solid ${CARD_LINE}`,
  borderRadius: 28,
  padding: CARD_PAD,
} as const;

/** Where the money went: one bar split by category, then a row per category. */
function OutCard(props: { total: number; rows: ChartRow[] }) {
  const rows = withColors(props.rows);
  return (
    <div style={cardStyle}>
      <CardTitle title="Where the money went" total={props.total} />
      <div style={{ display: "flex", width: CARD_INNER, height: SPLIT_H, marginTop: 22 }}>
        {rows.map((r, i) => (
          <div
            key={r.name}
            style={{
              display: "flex",
              flexGrow: r.amount,
              flexBasis: 0,
              minWidth: 8,
              height: SPLIT_H,
              marginLeft: i ? 4 : 0,
              backgroundColor: r.color,
              borderTopLeftRadius: i === 0 ? 12 : 3,
              borderBottomLeftRadius: i === 0 ? 12 : 3,
              borderTopRightRadius: i === rows.length - 1 ? 12 : 3,
              borderBottomRightRadius: i === rows.length - 1 ? 12 : 3,
            }}
          />
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginTop: 18 }}>
        {rows.map((r) => (
          <div key={r.name} style={{ display: "flex", alignItems: "center", height: OUT_ROW }}>
            <div
              style={{
                display: "flex",
                width: 20,
                height: 20,
                borderRadius: 6,
                backgroundColor: r.color,
                marginRight: 18,
              }}
            />
            <RowText name={r.name} share={r.share} amount={r.amount} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Where the money came from: a row per source, with a bar on the scale of the largest. */
function InCard(props: { total: number; rows: ChartRow[]; first: boolean }) {
  const largest = Math.max(...props.rows.map((r) => r.amount));
  return (
    <div style={{ ...cardStyle, marginTop: props.first ? 0 : CARD_GAP }}>
      <CardTitle title="Where it came from" total={props.total} />
      <div style={{ display: "flex", flexDirection: "column", marginTop: 10 }}>
        {props.rows.map((r) => (
          <div
            key={r.name}
            style={{ display: "flex", flexDirection: "column", height: IN_ROW, paddingTop: 14 }}
          >
            <div style={{ display: "flex", height: 40 }}>
              <RowText name={r.name} share={r.share} amount={r.amount} />
            </div>
            <div
              style={{
                display: "flex",
                width: CARD_INNER,
                height: 14,
                marginTop: 8,
                borderRadius: 7,
                backgroundColor: MINT_TRACK,
              }}
            >
              <div
                style={{
                  display: "flex",
                  width: Math.max(8, (CARD_INNER * r.amount) / largest),
                  height: 14,
                  borderRadius: 7,
                  backgroundColor: r.unsorted || r.other ? UNSORTED_COLOR : MINT,
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface PnLChartInput {
  pnl: BankPnL;
  /** e.g. "1 Apr–15 Dec 2026" */
  periodLabel: string;
  /** When the P&L covers one account only. */
  accountName?: string;
}

/** The chart's height for these rows, so nothing is cut off or left empty. */
function heightFor(outRows: number, inRows: number, notes: number): number {
  const card = (inner: number) => CARD_PAD * 2 + 2 + TITLE_H + inner;
  const out = outRows ? card(22 + SPLIT_H + 18 + outRows * OUT_ROW) : 0;
  const inn = inRows ? card(10 + inRows * IN_ROW) + (outRows ? CARD_GAP : 0) : 0;
  const noteBlock = notes ? 18 + notes * NOTE_ROW : 0;
  return HEADER_H + BODY_PAD + out + inn + noteBlock + BODY_PAD;
}

/** The P&L picture, as PNG bytes. */
export async function renderBankPnLChart({
  pnl,
  periodLabel,
  accountName,
}: PnLChartInput): Promise<Buffer> {
  const outRows = chartRows(pnl.outByCategory, MAX_OUT_ROWS);
  const inRows = chartRows(pnl.inBySource, MAX_IN_ROWS);
  const notes: string[] = [];
  if (pnl.unsorted.count) {
    notes.push(
      `${pnl.unsorted.count} line${pnl.unsorted.count === 1 ? " isn't" : "s aren't"} categorised in Zoho yet (grey).`,
    );
  }
  if (pnl.toMatch.count) {
    notes.push(
      `${pnl.toMatch.count} payment${pnl.toMatch.count === 1 ? "" : "s"} to match with invoices or bills in Zoho.`,
    );
  }
  if (pnl.notCounted.count) {
    notes.push(
      `Not counted: ${rupees(pnl.notCounted.amount)} of transfers between own accounts or owner money.`,
    );
  }

  const image = new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        backgroundColor: PAGE,
      }}
    >
      <Header pnl={pnl} periodLabel={periodLabel} accountName={accountName} />
      <div style={{ display: "flex", flexDirection: "column", padding: BODY_PAD }}>
        {outRows.length ? <OutCard total={pnl.moneyOut} rows={outRows} /> : null}
        {inRows.length ? (
          <InCard total={pnl.moneyIn} rows={inRows} first={!outRows.length} />
        ) : null}
        {notes.length ? (
          <div style={{ display: "flex", flexDirection: "column", marginTop: 18 }}>
            {notes.map((n) => (
              <div
                key={n}
                style={{
                  display: "flex",
                  alignItems: "center",
                  height: NOTE_ROW,
                  paddingLeft: 8,
                  fontSize: 25,
                  color: MUTED,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: FAINT,
                    marginRight: 16,
                  }}
                />
                {n}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>,
    { width: WIDTH, height: heightFor(outRows.length, inRows.length, notes.length) },
  );
  return Buffer.from(await image.arrayBuffer());
}
