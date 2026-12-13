import { notFound } from "next/navigation";
import { demos } from "@/components/catalog";
import { Player } from "@/components/trials/ResourceDetail";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const item = demos.find(resource => resource.id === id);
  if (!item) notFound();
  return <main className="trial-standalone"><Player key={id} item={item} /></main>;
}
