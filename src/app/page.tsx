import type { Metadata } from "next";
import { LandingPage } from "@/components/landing/landing-page";

export const metadata: Metadata = {
  title: "Bookkeeping as easy as sending a text",
  description:
    "Pency is an AI accountant on WhatsApp for Indian businesses. Send a bill, a bank statement or a question, and Pency keeps your Zoho Books up to date and shows you where your money went.",
};

export default function Page() {
  return <LandingPage />;
}
