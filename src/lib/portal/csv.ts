/** CSV export for the portal's tables and reports. */

export type Cell = string | number | null | undefined;

/**
 * One CSV cell. Quotes when needed, and defuses text a spreadsheet would run
 * as a formula (a client or vendor name can be anything).
 */
export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number")
    return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : "";
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: Cell[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

/** Saves a CSV in the browser. A BOM keeps ₹ and names readable in Excel. */
export function downloadCsv(filename: string, header: string[], rows: Cell[][]): void {
  const blob = new Blob([`﻿${toCsv(header, rows)}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
