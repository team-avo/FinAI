import { type PnLChartInput, renderBankPnLChart } from "@/lib/bank/pnl-chart";
import { sendImage, uploadMedia } from "./client";

/** Draws the P&L as a picture and sends it into the user's WhatsApp chat. */
export async function sendBankPnLChart(to: string, chart: PnLChartInput): Promise<void> {
  const png = await renderBankPnLChart(chart);
  const mediaId = await uploadMedia(png, { filename: "pnl.png", mimeType: "image/png" });
  await sendImage({
    to,
    mediaId,
    caption: `P&L · ${chart.accountName ?? "All accounts"} · ${chart.periodLabel}`,
  });
}
