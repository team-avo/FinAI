import { z } from "zod";

/**
 * What the landing page's sign-up form accepts. The form uses these lists and
 * patterns for its own checks, and the server re-checks every sign-up against
 * `signupInput` before saving it, so the two can't drift apart.
 */

export const PLAN_IDS = ["basic", "pro", "exclusive"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/** Where the FinAI team is with a sign-up, set in the admin portal. */
export const SIGNUP_STATUSES = ["new", "contacted", "approved", "rejected"] as const;
export type SignupStatus = (typeof SIGNUP_STATUSES)[number];

export const BUSINESS_TYPES = [
  "Sole proprietorship",
  "Partnership",
  "LLP",
  "Private limited company",
  "Public limited company",
  "Other",
] as const;

export const TURNOVER = [
  "Under ₹40 lakh",
  "₹40 lakh – ₹1.5 crore",
  "₹1.5 crore – ₹5 crore",
  "₹5 crore – ₹20 crore",
  "Over ₹20 crore",
] as const;

export const STATES = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;

export const BOOKS = [
  "Zoho Books",
  "Tally Prime",
  "QuickBooks",
  "Other software",
  "None yet",
] as const;
export const TEAM_SIZES = ["Just me", "2–5 people", "6–20 people", "More than 20"] as const;
export const INVOICE_VOLUMES = ["Under 50", "50–200", "200–1,000", "More than 1,000"] as const;

export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Indian mobile number, 10 digits, without the +91. */
export const MOBILE = /^[6-9]\d{9}$/;
export const PIN = /^[1-9]\d{5}$/;

const required = (max: number) => z.string().trim().min(1).max(max);
/** Optional text: blank becomes null. */
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);
/** Optional choice from a list: blank becomes null. */
const optionalChoice = <T extends readonly [string, ...string[]]>(list: T) =>
  z.union([z.enum(list), z.literal("")]).transform((v) => (v === "" ? null : v));
/** Optional code that must match a pattern when given: blank becomes null. */
const optionalCode = (re: RegExp) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === "" || re.test(v))
    .transform((v) => v || null);

export const signupInput = z.object({
  plan: z.enum(PLAN_IDS),
  companyName: required(200),
  businessType: z.enum(BUSINESS_TYPES),
  industry: optional(120),
  gstin: optionalCode(GSTIN),
  pan: optionalCode(PAN),
  turnover: optionalChoice(TURNOVER),
  fullName: required(120),
  role: optional(120),
  email: z.string().trim().toLowerCase().max(255).regex(EMAIL),
  phone: z.string().regex(MOBILE),
  address: required(500),
  city: required(100),
  state: z.enum(STATES),
  pin: z.string().regex(PIN),
  books: z.enum(BOOKS),
  users: optionalChoice(TEAM_SIZES),
  invoices: optionalChoice(INVOICE_VOLUMES),
  consent: z.literal(true),
  /** Hidden from people; anything typed here means a bot filled the form. */
  website: z.string().max(200).optional(),
});

export type SignupInput = z.input<typeof signupInput>;
