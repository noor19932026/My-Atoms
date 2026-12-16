import { editorAccess } from "@/lib/session";
import CommunityDetail from "@/components/community/CommunityDetail";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CommunityDetail access={await editorAccess()} key={id} id={id}/>;
}
