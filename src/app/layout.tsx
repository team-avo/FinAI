import type { Metadata } from "next";
import { IBM_Plex_Mono, Schibsted_Grotesk } from "next/font/google";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { TRPCProvider } from "@/components/providers/trpc-provider";
import "./globals.css";

// The same typefaces as the landing page and the admin portal.
const appSans = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-app-sans",
  display: "swap",
});

const appMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-app-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "pency.ai",
    template: "%s · pency.ai",
  },
  description: "AI-first accounting for modern businesses.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${appSans.variable} ${appMono.variable}`}>
      <body className="bg-bg text-fg font-sans antialiased">
        <ThemeProvider>
          <TRPCProvider>
            {children}
            <Toaster
              theme="dark"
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
          </TRPCProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
