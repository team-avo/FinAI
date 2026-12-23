import { pgEnum } from "drizzle-orm/pg-core";

/**
 * FinAI's plans. A company picks one when it signs up; the FinAI team can
 * change it in the super-admin portal. Kept in its own file so both the
 * organizations and sign-ups tables can use it without importing each other.
 */
export const signupPlanEnum = pgEnum("signup_plan", ["basic", "pro", "exclusive"]);
