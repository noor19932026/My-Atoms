import { notFound } from "next/navigation";
import { enabled } from "@/lib/operations/access";
import Console from "./Console";
import "./admin.css";

export const dynamic = "force-dynamic";
export const metadata = { title:"运营管理 · Atoms Mini", robots:{index:false,follow:false} };

export default function Page() {
  if (!enabled()) notFound();
  return <Console/>;
}
