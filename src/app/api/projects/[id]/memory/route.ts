import { accessProjectScope,editorAccess,missing } from "@/lib/session";
import { memory,saveMemory } from "@/lib/context/memory";
import { StaleReview } from "@/lib/store";
type Context={params:Promise<{id:string}>};
export const dynamic="force-dynamic";

async function handle(req:Request,ctx:Context) {
  const {id}=await ctx.params;
  const write=req.method==="POST";
  const scope=await accessProjectScope(id,write?req:undefined);
  if (!scope || await editorAccess()==="viewer") return missing();
  const base=scope.project.draftVersionId;
  const stale=()=>Response.json({error:"草稿或约定已变化，请重新加载后核对。"},{status:409});
  if (!base) return stale();
  try {
    const body=write && await req.json().catch(()=>null);
    if (write && body?.base!==base) return stale();
    const data=write?saveMemory(id,base,body.revision,body.items):memory(id,base);
    return data ? Response.json({...data,base},{headers:{"Cache-Control":"private, no-store"}}) :
      Response.json({error:"每项最多 600 字，请移除敏感信息和代码。"},{status:400});
  } catch(error) {
    if (error instanceof StaleReview) return stale();
    throw error;
  }
}
export const GET=handle;
export const POST=handle;
