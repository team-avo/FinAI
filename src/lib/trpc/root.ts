import { router } from "./init";
import { contactsRouter } from "./routers/contacts";
import { itemsRouter } from "./routers/items";
import { invoicesRouter } from "./routers/invoices";
import { expensesRouter } from "./routers/expenses";
import { reportsRouter } from "./routers/reports";
import { dashboardRouter } from "./routers/dashboard";
import { settingsRouter } from "./routers/settings";
import { paymentsRouter } from "./routers/payments";
import { dashboardsRouter } from "./routers/dashboards";
import { aggregateRouter } from "./routers/aggregate";
import { notificationsRouter } from "./routers/notifications";
import { approvalsRouter } from "./routers/approvals";
import { membersRouter } from "./routers/members";
import { gst2bRouter } from "./routers/gst2b";
import { moneyCheckRouter } from "./routers/money-check";
import { bankRouter } from "./routers/bank";
import { activityRouter } from "./routers/activity";
import { briefingsRouter } from "./routers/briefings";
import { zohoRouter } from "./routers/zoho";
import { adminRouter } from "./routers/admin";
import { homeRouter } from "./routers/home";
import { signupsRouter } from "./routers/signups";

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
  members: membersRouter,
  gst2b: gst2bRouter,
  moneyCheck: moneyCheckRouter,
  bank: bankRouter,
  activity: activityRouter,
  briefings: briefingsRouter,
  zoho: zohoRouter,
  signups: signupsRouter,
  admin: adminRouter,
  home: homeRouter,
});

export type AppRouter = typeof appRouter;
