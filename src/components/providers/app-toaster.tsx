"use client";

import { useTheme } from "next-themes";
import { Toaster } from "sonner";

/** Toasts in the page's own theme. */
export function AppToaster() {
  const { theme, forcedTheme } = useTheme();
  return (
    <Toaster
      theme={(forcedTheme ?? theme) === "light" ? "light" : "dark"}
      position="bottom-right"
      toastOptions={{
        style: {
          background: "var(--color-bg-elevated)",
          border: "1px solid var(--color-border)",
          color: "var(--color-fg)",
          fontFamily: "var(--font-sans)",
          fontSize: "13px",
        },
      }}
    />
  );
}
