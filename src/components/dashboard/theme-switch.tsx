"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const OPTIONS = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
] as const;

const noop = () => () => {};

/**
 * Light or dark, for this browser. The server can't know the saved choice, so
 * neither option shows as chosen until the page has loaded.
 */
export function ThemeSwitch({ collapsed }: { collapsed: boolean }) {
  const { theme, setTheme } = useTheme();
  const loaded = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const current = loaded ? theme : undefined;

  if (collapsed) {
    const next = current === "light" ? OPTIONS[1] : OPTIONS[0];
    const label = `Switch to ${next.value} theme`;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => setTheme(next.value)}
            aria-label={label}
            className="flex h-9 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-bg-elevated hover:text-fg"
          >
            <next.icon className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <div className="pb-2">
      <p
        id="theme-heading"
        className="px-2.5 pb-1.5 pt-1 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-fg-subtle"
      >
        Theme
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset's legend can't share the menu's heading style. */}
      <div
        role="group"
        aria-labelledby="theme-heading"
        className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg-elevated p-1"
      >
        {OPTIONS.map(({ value, label, icon: Icon }) => {
          const on = current === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={on}
              onClick={() => setTheme(value)}
              className={cn(
                "flex h-8 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-medium transition-colors",
                on ? "bg-brand/15 text-brand" : "text-fg-muted hover:bg-bg-subtle hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
