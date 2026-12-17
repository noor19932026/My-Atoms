import { readTransaction } from "../store";

const stages: Record<string,string> = {
  TASK:"理解需求", INTENT:"判断意图", PLAN:"梳理目标与保留项", ITERATION:"讨论修改方案",
  WEB_GENERATE:"生成应用", DEVELOPMENT:"编写代码", WEB_EDIT:"修改代码", QUESTION:"核对项目问题",
  DIAGNOSIS:"定位问题", DIAGNOSTICS:"检查故障", ACCEPTANCE:"制定或复核验收计划", REPAIR:"修复候选", VISION:"分析选区",
};
const routes: Record<string,string> = { question:"已识别为提问", repair:"已识别为故障反馈，准备复现",
  change:"已识别为修改需求", discuss:"正在讨论方案", clarify:"有细节需要澄清", versions:"正在查询版本记录",
  withdraw:"正在核对撤回范围", protect:"正在检查保护规则", capability:"正在核对支持范围" };
const failures: Record<string,string> = { http_error:"请求被模型服务拒绝", timeout:"响应超时", network_error:"网络异常",
  invalid_json:"返回格式无效", truncated:"输出被截断", empty_response:"返回为空", cancelled:"已取消", invalid_envelope:"响应格式异常" };

export function milestone(stage: string, outcome: string, d: {field?:string;http?:number;sizes?:{user?:number};ms?:number},
  input?: number, output?: number) {
  const name = stages[stage] ?? "请求模型";
  if (outcome === "sent") return name + " · 已发送" + (d.sizes?.user ? " " + d.sizes.user + " 字符的任务资料" : "");
  if (outcome === "received") return name + " · 已收到回复" +
    (input != null && output != null ? "，输入 " + input + " / 输出 " + output + " Token" : "");
  if (stage === "ROUTE") return routes[outcome] ?? "已确定处理方式";
  if (stage === "TOOL") return "正在" + ({read:"读取相关源码",search:"搜索实现位置",inspect:"检查预览",measure:"测量布局"}[outcome] ?? "核对项目证据");
  if (stage === "BROWSER") return "浏览器检查 · " + ({ passed:"已通过",failed:"发现问题",busy:"等待可用名额",
    needs_review:"缺少可靠结果",skipped:"未执行",timeout:"检查超时" }[outcome] ?? "未取得结果");
  if (stage === "DEBUG") return ({ reproducing:"正在复现原稿行为",repairing:"正在生成修复候选",
    checking:"正在构建并复测候选",planning:"正在确定可验证的目标" }[outcome]);
  if (stage === "RECOVERY") return outcome === "repeated_failure" ? "未取得新进展，已停止重复修改" : "正在按失败原因调整处理方式";
  if (stage === "CHECK_PLAN") return outcome === "accepted" ? "已确认可执行的验收步骤" : "正在核对验收条件";
  if (stage === "COVERAGE") return outcome === "covered" ? "已核对目标与实测结果" : "正在检查未覆盖的要求";
  if (stage === "REPAIR_GATE") return outcome === "observed_failure" ? "已复现问题，正在核查修复范围" : "正在核查源码依据";
  if (stage === "BUILD") return outcome === "passed" ? "构建通过，正在检查运行效果" : "正在编译候选";
  if (stage === "CACHE") return "已复用当前版本的检查结果";
  if (stage === "DELEGATION") return outcome === "reuse_goals" ? "目标已明确，沿用这轮要求" : "正在拆分目标和保留项";
  if (stage === "MEMORY") return "已核对近期需求和当前版本";
  if (failures[outcome]) return name + " · " + failures[outcome] + (d.http && d.http >= 400 ? " HTTP " + d.http : "");
}

export function progress(pid:string, ref:string, cursor:number) {
  const [kind,id] = ref.split(":");
  return readTransaction(sql => {
    const row = kind === "message" ? sql.prepare("SELECT started,finished FROM workspace_messages WHERE pid=? AND id=?").get(pid,id) :
      sql.prepare(`SELECT json_extract(body,'$.startedAt') started,json_extract(body,'$.finishedAt') finished
        FROM ${kind === "debug" ? "debug_jobs" : "runs"} WHERE pid=? AND id=?`).get(pid,id);
    if (!row) return;
    const events = sql.prepare(`SELECT t.seq,t.stage,t.outcome,t.details,t.at,c.input_tokens,c.output_tokens
      FROM turn_usage_links l JOIN turn_trace t ON t.turn=l.turn
      LEFT JOIN turn_usage_calls c ON c.turn=t.turn AND c.call=t.call
      WHERE l.scope=? AND l.ref=? AND t.seq>? ORDER BY t.seq LIMIT 80`).all("project:"+pid,ref,cursor);
    const steps = events.flatMap(e => {
      const detail = JSON.parse(String(e.details));
      const text = milestone(String(e.stage), String(e.outcome), detail, e.input_tokens as number, e.output_tokens as number);
      return text ? [{seq:Number(e.seq), text, at:Number(e.at), ms:detail.ms}] : [];
    });
    return { started:Number(row.started), cursor:Number(events.at(-1)?.seq ?? cursor), steps,
      done:events.length<80 && (!!row.finished || Date.now()-Number(row.started)>25*60_000) };
  });
}
