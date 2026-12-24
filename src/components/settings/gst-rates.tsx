"use client";

import { Percent } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  defaultGstRate,
  GST_RATE_OPTIONS,
  type GstRateGroup,
  normaliseGstRates,
} from "@/lib/gst-rates";
import { trpc } from "@/lib/trpc/client";

const GROUPS: { group: GstRateGroup; title: string; note?: string }[] = [
  { group: "current", title: "Current rates (GST 2.0, from 22 Sep 2025)" },
  { group: "special", title: "Special rates" },
  {
    group: "older",
    title: "Older rates",
    note: "Only for credit notes or corrections to invoices from before 22 Sep 2025.",
  },
];

const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((r, i) => r === b[i]);

/**
 * Settings → Tax Rates: asks which GST rates the company charges on its sales.
 * pency.ai drafts invoices at the usual rate and asks before using any other.
 */
export function GstRatesCard() {
  const query = trpc.settings.gstRates.useQuery();
  const [edited, setEdited] = useState<number[] | null>(null);
  const save = trpc.settings.setGstRates.useMutation({
    onSuccess: () => {
      toast.success("GST rates saved");
      setEdited(null);
      query.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  const saved = query.data?.selected ?? null;
  const canEdit = query.data?.canEdit ?? false;
  const picked = edited ?? saved ?? [];
  const changed = !same(picked, saved ?? []);
  const usual = defaultGstRate(picked.length ? picked : null);

  const toggle = (rate: number, on: boolean) =>
    setEdited(normaliseGstRates(on ? [...picked, rate] : picked.filter((r) => r !== rate)));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Percent className="h-4 w-4" />
          Which GST rates does your company charge?
          {!query.isLoading && saved === null && <Badge variant="warning">Not answered</Badge>}
        </CardTitle>
        <CardDescription>
          Tick every rate that appears on your sales invoices. pency.ai drafts invoices at your usual
          rate and asks before using any other. It picks CGST + SGST or IGST from the client's
          state.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {query.isLoading ? (
          <ShimmerSkeleton className="h-40 rounded" />
        ) : (
          <>
            {GROUPS.map(({ group, title, note }) => (
              <fieldset key={group} className="space-y-2">
                <legend className="text-[13px] font-medium text-fg">{title}</legend>
                {note && <p className="text-[12px] text-fg-muted">{note}</p>}
                <div className="grid gap-2 sm:grid-cols-2">
                  {GST_RATE_OPTIONS.filter((o) => o.group === group).map((o) => {
                    const id = `gst-rate-${o.rate}`;
                    return (
                      <label
                        key={o.rate}
                        htmlFor={id}
                        className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 has-[:disabled]:cursor-default"
                      >
                        <Checkbox
                          id={id}
                          className="mt-0.5"
                          checked={picked.includes(o.rate)}
                          disabled={!canEdit || save.isPending}
                          onCheckedChange={(v) => toggle(o.rate, v === true)}
                        />
                        <span>
                          <span className="block font-mono text-[13px] text-fg">{o.rate}%</span>
                          <span className="block text-[12px] text-fg-muted">{o.hint}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}

            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
              {canEdit ? (
                <Button
                  size="sm"
                  disabled={!changed || picked.length === 0 || save.isPending}
                  onClick={() => save.mutate({ rates: picked })}
                >
                  {save.isPending ? "Saving…" : "Save GST rates"}
                </Button>
              ) : (
                <p className="text-[13px] text-fg-muted">
                  Only owners and accountants can change these.
                </p>
              )}
              <p className="text-[12px] text-fg-muted">
                {picked.length === 0
                  ? "Until you answer, pency.ai drafts invoices at 18%."
                  : usual === null
                    ? "pency.ai will ask which rate applies to each new invoice."
                    : `New invoices use ${usual}% unless you name another rate.`}
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
