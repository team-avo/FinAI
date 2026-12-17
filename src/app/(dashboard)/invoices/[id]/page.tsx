import { InvoiceView } from "@/components/portal/invoice-view";

export const metadata = { title: "Invoice" };

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InvoiceView id={safeDecode(id)} />;
}
