import { router } from "./init";
import { activityRouter } from "./routers/activity";
import { adminRouter } from "./routers/admin";
import { aggregateRouter } from "./routers/aggregate";
import { approvalsRouter } from "./routers/approvals";
import { bankRouter } from "./routers/bank";
import { billInboxRouter } from "./routers/bill-inbox";
import { briefingsRouter } from "./routers/briefings";
import { contactsRouter } from "./routers/contacts";
import { dashboardRouter } from "./routers/dashboard";
import { dashboardsRouter } from "./routers/dashboards";
import { expensesRouter } from "./routers/expenses";
import { gmailRouter } from "./routers/gmail";
import { gst2bRouter } from "./routers/gst2b";
import { homeRouter } from "./routers/home";
import { invoicesRouter } from "./routers/invoices";
import { itemsRouter } from "./routers/items";
import { journalsRouter } from "./routers/journals";
import { membersRouter } from "./routers/members";
import { moneyCheckRouter } from "./routers/money-check";
import { notificationsRouter } from "./routers/notifications";
import { paymentsRouter } from "./routers/payments";
import { reportsRouter } from "./routers/reports";
import { selfSignupRouter } from "./routers/self-signup";
import { settingsRouter } from "./routers/settings";
import { signupsRouter } from "./routers/signups";
import { whatsappRouter } from "./routers/whatsapp";
import { zohoRouter } from "./routers/zoho";

export const appRouter = router({
  contacts: contactsRouter,
  items: itemsRouter,
  invoices: invoicesRouter,
  expenses: expensesRouter,
  reports: reportsRouter,
  dashboard: dashboardRouter,
  settings: settingsRouter,
  payments: paymentsRouter,
  dashboards: dashboardsRouter,
  aggregate: aggregateRouter,
  notifications: notificationsRouter,
  approvals: approvalsRouter,
  journals: journalsRouter,
  members: membersRouter,
  gst2b: gst2bRouter,
  moneyCheck: moneyCheckRouter,
  bank: bankRouter,
  activity: activityRouter,
  briefings: briefingsRouter,
  zoho: zohoRouter,
  whatsapp: whatsappRouter,
  billInbox: billInboxRouter,
  gmail: gmailRouter,
  signups: signupsRouter,
  selfSignup: selfSignupRouter,
  admin: adminRouter,
  home: homeRouter,
});

export type AppRouter = typeof appRouter;
