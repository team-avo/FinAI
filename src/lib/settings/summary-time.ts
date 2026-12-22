/**
 * When a WhatsApp number gets its daily summary: "HH:MM" in India time, on the
 * hour or half hour.
 */

/** Used until the number picks a time. */
export const DEFAULT_SUMMARY_TIME = "09:30";

/** The times offered as choices in WhatsApp. Any other time can be typed. */
export const TIME_CHOICES = [
  "08:00",
  "09:00",
  "10:00",
  "12:00",
  "18:00",
  "19:00",
  "20:00",
  "21:00",
  "22:00",
] as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** Round minutes to the nearest half hour, wrapping past midnight. */
function toHalfHour(hours: number, minutes: number): string {
  const total = Math.round((hours * 60 + minutes) / 30) * 30;
  const wrapped = ((total % 1440) + 1440) % 1440;
  return `${pad(Math.floor(wrapped / 60))}:${pad(wrapped % 60)}`;
}

/**
 * Read a time someone typed: "7pm", "7:30 pm", "19:00", "9", "9 am", "noon".
 * Rounded to the nearest half hour. A bare 1–7 is read as pm, since nobody
 * wants a summary at 3 in the morning; 8–11 as am. Null if it isn't a time.
 */
export function parseSummaryTime(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
  if (t === "noon" || t === "midday") return "12:00";
  const m = t.match(/^(\d{1,2})(?:[:. ]?(\d{2}))? ?(am|pm|a|p)?$/);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = m[2] ? Number(m[2]) : 0;
  const meridiem = m[3]?.startsWith("a") ? "am" : m[3]?.startsWith("p") ? "pm" : null;
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === "pm" && hours !== 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
  } else {
    if (hours > 23) return null;
    if (!m[2] && hours >= 1 && hours <= 7) hours += 12;
  }
  return toHalfHour(hours, minutes);
}

/** "19:00" → "7:00 pm". */
export function formatSummaryTime(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const meridiem = h >= 12 ? "pm" : "am";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${pad(m)} ${meridiem}`;
}

/** Is this a time FinAI stores ("HH:MM", on the hour or half hour)? */
export function isSummaryTime(time: string): boolean {
  const m = time.match(/^(\d{2}):(\d{2})$/);
  return Boolean(m && Number(m[1]) < 24 && (m[2] === "00" || m[2] === "30"));
}

/** Current India time as "HH:MM". */
export function indiaTime(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
}
