"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { AlertCircle, CheckCircle2, ExternalLink, Monitor, Plug, Smartphone } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { BillInboxCard } from "@/components/settings/bill-inbox";
import { TeamTab } from "@/components/settings/team-tab";
import { WhatsAppConnectCard } from "@/components/settings/whatsapp-connect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc/client";

const orgSchema = z.object({
  name: z.string().min(1, "Name is required"),
  gstin: z.string().max(15).optional(),
  pan: z.string().max(10).optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  stateCode: z.string().max(2).optional(),
  pincode: z.string().max(6).optional(),
  phone: z.string().max(15).optional(),
  email: z.string().email().optional().or(z.literal("")),
  fiscalYearStart: z.string().optional(),
});

type OrgValues = z.infer<typeof orgSchema>;

const profileSchema = z.object({ name: z.string().min(1, "Name is required") });
const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, "Required"),
    newPassword: z.string().min(8, "Minimum 8 characters"),
    confirmPassword: z.string().min(1, "Required"),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

type ProfileValues = z.infer<typeof profileSchema>;
type PasswordValues = z.infer<typeof passwordSchema>;

export default function SettingsPage() {
  return (
    <Suspense>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const defaultTab = searchParams.get("tab") ?? "org";
  const zohoConnected = searchParams.get("zoho_connected") === "1";
  const zohoError = searchParams.get("zoho_error");

  useEffect(() => {
    if (zohoConnected) toast.success("Zoho Books connected");
    if (zohoError) toast.error(`Zoho connect failed: ${zohoError}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const org = trpc.settings.org.useQuery();
  const coa = trpc.settings.coa.useQuery({ type: "all" });
  const taxRates = trpc.settings.taxRates.useQuery();
  const profile = trpc.settings.profile.useQuery();
  const activeSessions = trpc.settings.activeSessions.useQuery();

  const updateOrg = trpc.settings.updateOrg.useMutation({
    onSuccess: () => {
      toast.success("Organization updated");
      org.refetch();
    },
    onError: (err) => toast.error(err.message),
  });
  const updateProfile = trpc.settings.updateProfile.useMutation({
    onSuccess: () => {
      toast.success("Profile updated");
      profile.refetch();
    },
    onError: (err) => toast.error(err.message),
  });
  const changePassword = trpc.settings.changePassword.useMutation({
    onSuccess: () => {
      toast.success("Password changed");
      pwForm.reset();
    },
    onError: (err) => toast.error(err.message),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<OrgValues>({
    resolver: zodResolver(orgSchema),
  });
  const profileForm = useForm<ProfileValues>({ resolver: zodResolver(profileSchema) });
  const pwForm = useForm<PasswordValues>({ resolver: zodResolver(passwordSchema) });

  useEffect(() => {
    if (profile.data) profileForm.reset({ name: profile.data.name });
  }, [profile.data]);

  useEffect(() => {
    if (org.data) {
      reset({
        name: org.data.name,
        gstin: org.data.gstin ?? "",
        pan: org.data.pan ?? "",
        address: org.data.address ?? "",
        city: org.data.city ?? "",
        state: org.data.state ?? "",
        stateCode: org.data.stateCode ?? "",
        pincode: org.data.pincode ?? "",
        phone: org.data.phone ?? "",
        email: org.data.email ?? "",
        fiscalYearStart: org.data.fiscalYearStart,
      });
    }
  }, [org.data, reset]);

  return (
    <div className="max-w-4xl mx-auto space-y-4">
      <h1 className="text-base font-semibold text-fg">Settings</h1>

      <Tabs defaultValue={defaultTab}>
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="org">Organization</TabsTrigger>
          <TabsTrigger value="team">Team</TabsTrigger>
          <TabsTrigger value="coa">Chart of Accounts</TabsTrigger>
          <TabsTrigger value="tax">Tax Rates</TabsTrigger>
          <TabsTrigger value="integrations">Integrations</TabsTrigger>
        </TabsList>

        {/* Profile Tab */}
        <TabsContent value="profile" className="space-y-4">
          {/* Name */}
          <Card>
            <CardHeader>
              <CardTitle>Personal Information</CardTitle>
              <CardDescription>Update your display name.</CardDescription>
            </CardHeader>
            <CardContent>
              {profile.isLoading ? (
                <div className="space-y-2">
                  <ShimmerSkeleton className="h-8 w-48 rounded" />
                  <ShimmerSkeleton className="h-8 rounded" />
                </div>
              ) : (
                <form
                  onSubmit={profileForm.handleSubmit((d) => updateProfile.mutate(d))}
                  className="space-y-3 max-w-sm"
                >
                  <div className="space-y-1.5">
                    <Label>Email</Label>
                    <Input value={profile.data?.email ?? ""} disabled className="text-fg-muted" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Name *</Label>
                    <Input {...profileForm.register("name")} placeholder="Your name" />
                    {profileForm.formState.errors.name && (
                      <p className="text-[12px] text-negative">
                        {profileForm.formState.errors.name.message}
                      </p>
                    )}
                  </div>
                  <Button type="submit" disabled={updateProfile.isPending}>
                    {updateProfile.isPending ? "Saving..." : "Save"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>

          {/* Change Password */}
          <Card>
            <CardHeader>
              <CardTitle>Change Password</CardTitle>
              <CardDescription>Minimum 8 characters.</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={pwForm.handleSubmit((d) => changePassword.mutate(d))}
                className="space-y-3 max-w-sm"
              >
                <div className="space-y-1.5">
                  <Label>Current password</Label>
                  <Input
                    {...pwForm.register("currentPassword")}
                    type="password"
                    autoComplete="current-password"
                  />
                  {pwForm.formState.errors.currentPassword && (
                    <p className="text-[12px] text-negative">
                      {pwForm.formState.errors.currentPassword.message}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label>New password</Label>
                  <Input
                    {...pwForm.register("newPassword")}
                    type="password"
                    autoComplete="new-password"
                  />
                  {pwForm.formState.errors.newPassword && (
                    <p className="text-[12px] text-negative">
                      {pwForm.formState.errors.newPassword.message}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label>Confirm new password</Label>
                  <Input
                    {...pwForm.register("confirmPassword")}
                    type="password"
                    autoComplete="new-password"
                  />
                  {pwForm.formState.errors.confirmPassword && (
                    <p className="text-[12px] text-negative">
                      {pwForm.formState.errors.confirmPassword.message}
                    </p>
                  )}
                </div>
                <Button type="submit" disabled={changePassword.isPending}>
                  {changePassword.isPending ? "Updating..." : "Update Password"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Active Sessions */}
          <Card>
            <CardHeader>
              <CardTitle>Active Sessions</CardTitle>
              <CardDescription>Devices where you're currently signed in.</CardDescription>
            </CardHeader>
            <CardContent className="p-0 pb-1">
              {activeSessions.isLoading ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 2 }).map((_, i) => (
                    <ShimmerSkeleton key={i} className="h-12 rounded" />
                  ))}
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Device</TableHead>
                      <TableHead>IP Address</TableHead>
                      <TableHead>Signed in</TableHead>
                      <TableHead>Expires</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activeSessions.data?.map((s) => {
                      const isMobile = /mobile|android|iphone/i.test(s.userAgent ?? "");
                      return (
                        <TableRow key={s.id}>
                          <TableCell>
                            <span className="flex items-center gap-1.5 text-fg-muted text-[12px]">
                              {isMobile ? (
                                <Smartphone className="h-3.5 w-3.5" />
                              ) : (
                                <Monitor className="h-3.5 w-3.5" />
                              )}
                              {s.userAgent?.slice(0, 40) ?? "Unknown device"}
                            </span>
                          </TableCell>
                          <TableCell className="font-mono text-[12px] text-fg-muted">
                            {s.ipAddress ?? "—"}
                          </TableCell>
                          <TableCell className="text-[12px] text-fg-muted">
                            {new Date(s.createdAt).toLocaleDateString("en-IN")}
                          </TableCell>
                          <TableCell className="text-[12px] text-fg-muted">
                            {new Date(s.expiresAt).toLocaleDateString("en-IN")}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Organization Tab */}
        <TabsContent value="org">
          <form onSubmit={handleSubmit((data) => updateOrg.mutate(data))} className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Organization Details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {org.isLoading ? (
                  <div className="space-y-3">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <ShimmerSkeleton key={i} className="h-8 rounded" />
                    ))}
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5 col-span-2">
                        <Label>Organization Name *</Label>
                        <Input {...register("name")} placeholder="AdvertOut" />
                        {errors.name && (
                          <p className="text-[12px] text-negative">{errors.name.message}</p>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <Label>GSTIN</Label>
                        <Input
                          {...register("gstin")}
                          placeholder="29AABCU9603R1ZX"
                          className="font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>PAN</Label>
                        <Input
                          {...register("pan")}
                          placeholder="AABCU9603R"
                          className="font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Phone</Label>
                        <Input {...register("phone")} placeholder="+91 98765 43210" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Email</Label>
                        <Input
                          {...register("email")}
                          type="email"
                          placeholder="hello@advertout.in"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label>Address</Label>
                      <Input {...register("address")} placeholder="Street address" />
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label>City</Label>
                        <Input {...register("city")} placeholder="Bengaluru" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>State</Label>
                        <Input {...register("state")} placeholder="Karnataka" />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Pincode</Label>
                        <Input
                          {...register("pincode")}
                          placeholder="560001"
                          className="font-mono"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5 max-w-xs">
                      <Label>Fiscal Year Start (MM-DD)</Label>
                      <Input
                        {...register("fiscalYearStart")}
                        placeholder="04-01"
                        className="font-mono"
                      />
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <div className="flex justify-end">
              <Button type="submit" disabled={updateOrg.isPending}>
                {updateOrg.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          </form>
        </TabsContent>

        {/* Chart of Accounts Tab */}
        <TabsContent value="team">
          <TeamTab />
        </TabsContent>

        <TabsContent value="coa">
          <Card>
            <CardHeader>
              <CardTitle>Chart of Accounts</CardTitle>
            </CardHeader>
            <CardContent className="p-0 pb-1">
              {coa.isLoading ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <ShimmerSkeleton key={i} className="h-8 rounded" />
                  ))}
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>System</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {coa.data?.map((acc) => (
                      <TableRow key={acc.id}>
                        <TableCell className="font-mono text-[12px] text-fg-muted">
                          {acc.code}
                        </TableCell>
                        <TableCell className="text-fg">{acc.name}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              acc.type === "asset"
                                ? "info"
                                : acc.type === "liability"
                                  ? "warning"
                                  : acc.type === "income"
                                    ? "positive"
                                    : acc.type === "expense"
                                      ? "negative"
                                      : "default"
                            }
                          >
                            {acc.type}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {acc.isSystem && <Badge variant="accent">System</Badge>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Integrations Tab */}
        <TabsContent value="integrations">
          <IntegrationsTab />
        </TabsContent>

        {/* Tax Rates Tab */}
        <TabsContent value="tax">
          <Card>
            <CardHeader>
              <CardTitle>GST Tax Rates</CardTitle>
            </CardHeader>
            <CardContent className="p-0 pb-1">
              {taxRates.isLoading ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <ShimmerSkeleton key={i} className="h-8 rounded" />
                  ))}
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Rate</TableHead>
                      <TableHead>Active</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {taxRates.data?.map((rate) => (
                      <TableRow key={rate.id}>
                        <TableCell className="font-medium text-fg">{rate.name}</TableCell>
                        <TableCell>
                          <Badge variant="default">{rate.type.toUpperCase()}</Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums">
                          {rate.rate}%
                        </TableCell>
                        <TableCell>
                          <Badge variant={rate.isActive ? "positive" : "default"}>
                            {rate.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function IntegrationsTab() {
  const status = trpc.zoho.status.useQuery();
  const [disconnecting, setDisconnecting] = useState(false);

  async function handleDisconnect() {
    if (!confirm("Disconnect Zoho Books? Dashboard will fall back to FinAI's own data.")) return;
    setDisconnecting(true);
    try {
      const res = await fetch("/api/zoho/disconnect", { method: "POST" });
      if (!res.ok) throw new Error(`Failed (${res.status})`);
      toast.success("Zoho Books disconnected");
      status.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Disconnect failed");
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug className="h-4 w-4" />
            Zoho Books
          </CardTitle>
          <CardDescription>
            Pull live invoices, expenses, and bank balances from your Zoho Books org. Without it,
            the dashboard shows data from FinAI's own ledger (built from AI tool calls).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {status.isLoading ? (
            <ShimmerSkeleton className="h-16 rounded" />
          ) : status.data?.connected ? (
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded border border-positive/30 bg-positive/5 p-3">
                <CheckCircle2 className="h-4 w-4 text-positive shrink-0 mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="text-[13px] text-fg">
                    Connected to{" "}
                    <span className="font-medium">{status.data.zohoOrgName ?? "Zoho org"}</span>
                    {!status.data.ownConnection && (
                      <span className="text-fg-muted"> (via a teammate)</span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-fg-muted">
                    org_id: {status.data.zohoOrgId}
                  </div>
                </div>
              </div>
              <div className="flex gap-2">
                {status.data.ownConnection ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleDisconnect}
                    disabled={disconnecting}
                  >
                    {disconnecting ? "Disconnecting…" : "Disconnect"}
                  </Button>
                ) : (
                  <Button size="sm" asChild>
                    <a href="/api/zoho/connect">Connect with my Zoho account</a>
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded border border-border bg-bg-muted/30 p-3">
                <AlertCircle className="h-4 w-4 text-fg-muted shrink-0 mt-0.5" />
                <div className="text-[13px] text-fg-muted">
                  Not connected. The dashboard is reading from FinAI's local ledger.
                </div>
              </div>
              <Button size="sm" asChild>
                <a href="/api/zoho/connect" className="flex items-center gap-1.5">
                  <Plug className="h-3.5 w-3.5" />
                  Connect Zoho Books
                  <ExternalLink className="h-3 w-3" />
                </a>
              </Button>
              <p className="text-[12px] text-fg-muted">
                You'll be redirected to Zoho to authorise. We request{" "}
                <code className="font-mono text-[11px]">ZohoBooks.fullaccess.all</code> so the
                dashboard can fetch invoices, expenses, payments, and bank balances.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <WhatsAppConnectCard />

      <BillInboxCard />
    </div>
  );
}
