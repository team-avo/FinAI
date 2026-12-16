import { ClientView } from "@/components/portal/client-view";

export const metadata = { title: "Client" };

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClientView id={safeDecode(id)} />;
}
