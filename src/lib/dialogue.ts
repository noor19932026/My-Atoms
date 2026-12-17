import { features } from "./features";
import { diagnosticContext, projectContext } from "./context/project";
import { isAppQuestion } from "./chat/answer";
import { limitRequest } from "./web/intent";
import { requestedField, targets } from "./planner";
import * as store from "./store";
import type { ChatLine, Exchange, Project, Run, Spec } from "./types";

export const capabilityLimit = limitRequest;

export function decide(project: Project, input: string, capability?: { kind: "answer" | "unsupported"; text: string } | null,
  intent?: "question" | "change" | "versions", retry?: boolean) {
  const startedAt = Date.now();
  const spec = project.spec;
  const log = store.listExchanges(project.id);
  const last = log.at(-1);
  let prompt = input;
  const reply = (kind: Exchange["kind"], text: string, choices?: string[], remember = false) => {
    const ts = Date.now();
    const exchange: Exchange = { id: store.uid(remember ? "qa_" : "msg_"), ts, durationMs: Math.max(0, ts - startedAt), prompt: input,
      text, choices, kind, baseVersionId: project.draftVersionId,
      ...(choices ? { basedOnProposal: store.pendingReview(project.id)?.id ?? null,
        basedOnRun: store.listRuns(project.id).at(-1)?.id ?? null } : {}) };
    store.saveExchange(project.id, exchange);
    return { exchange, prompt };
  };
  if (capability) return reply(capability.kind, capability.text);
  const limit = intent === "question" || intent === "versions" ? null : capabilityLimit(input);
  if (limit) return reply("unsupported", limit);
  if (!spec) {
    if (retry ?? /^(?:重试|重新生成|再试一次|再来一次|继续生成)[！!。]?$/.test(input)) {
      prompt = store.listRuns(project.id).at(-1)?.prompt ?? project.prompt;
      return { prompt, retry: true };
    }
    return { prompt };
  }
  if (!intent && /诊断|失败|报错|异常|出错|保存不了|无法保存/.test(input) && !/新增|加一个|字段改/.test(input)
      && (!spec?.web || /^(?:查看诊断|诊断|为什么|为何|怎么|请问)/.test(input))) {
    if (!features().diagnostics) return reply("answer", "当前未启用附加诊断。");
    const item = store.diagnostics(project.id)[0];
    if (!item) return reply("answer", "暂无错误证据。请在预览中再次操作，再打开「诊断」查看结果。");
    const { prefix, caution } = diagnosticContext(project, item);
    return reply("answer", [prefix + item.title, caution, item.evidence, "建议先检查以下内容。", item.action].filter(Boolean).join("\n"));
  }
  const answer = input.replace(/^(?:就用|选择|选|放在|加在)/, "").replace(/(?:模块|里面|里|吧|。)$/, "");
  if (!intent && !spec.web && last?.kind === "clarify" && last.choices?.includes(answer)) {
    if (!store.currentClarification(project, last, store.listRuns(project.id).at(-1)))
      return reply("unchanged", "草稿已经变化，请重新描述希望修改的模块和字段。");
    prompt = "给「" + answer + "」" + last.prompt;
  } else if (/^(?:取消|算了|不改了|不用了)$/.test(input)) {
    const pending = store.pendingReview(project.id);
    if (pending) return { exchange: store.cancelReview(project.id, pending.id), prompt };
    return reply("answer", "已取消，当前草稿保持不变。");
  }
  if (intent === "versions" || intent === "question" || (!intent && (isAppQuestion(prompt) ||
      /^(?:版本号|版本历史)$/.test(prompt) || (!spec.web && /^展示一下/.test(prompt))))) {
    const versionQuestion = /^(?:版本|版本号|版本历史)$|(?:版本|草稿).{0,5}(?:是多少|是什么|第几|哪一|有几个)|(?:多少|几个|哪个|第几).{0,3}版本/.test(prompt);
    if (intent === "versions" || (!intent && /上线|线上|发布/.test(prompt)) || versionQuestion) {
      const versions = store.listVersions(project.id);
      const live = versions.findIndex(v => v.id === project.publishedVersionId);
      return reply("answer", "当前草稿 V" + versions.length + (live < 0 ? "，还没有发布。" : "，线上 V" + (versions.length - live) + "。")
        + "可从「版本」菜单恢复草稿，点击「发布草稿」后访客才能看到更新。");
    }
    if (spec.web && /持久化|访客|谁能看|(?:刷新|关闭|重开).{0,10}(?:保存|保留|还在|丢失)|(?:数据|项目|源码|记录).{0,5}保存|保存.{0,3}(?:数据|在哪|到哪)/.test(prompt)) {
      return reply("answer", "项目源码和版本会保存。Web 应用的交互状态仅在当前页面中有效，刷新后重置。发布后持有链接的访客可打开已发布版本。");
    }
    if (!spec.web && /保存|持久化|数据在哪|访客|谁能看/.test(prompt)) {
      return reply("answer", "记录保存在服务器。预览和线上分别保存数据，访客只看到自己浏览器会话的记录。");
    }
    if ((!spec.web && /主题|颜色|主色/.test(prompt)) || /(?:主题色|主色)(?:是什么|是多少|是啥|[？?]|$)/.test(prompt))
      return reply("answer", "当前主题色为 " + spec.accent + "。可以发送“把主题色换成绿色”。");
    if (spec.web) return { prompt, question: true as const };
    const memory = projectContext(project, prompt);
    if (/(最初|最早|一开始|原始|确认的).{0,8}(需求|方案|目标|要求)/.test(prompt)) {
      return reply("answer", ["最初需求：" + memory.originalRequest, memory.plan?.goal,
        ...(memory.plan?.features ?? [])].filter(Boolean).join("\n"));
    }
    if (/(上次|之前|最近|上个版本).{0,8}(改了|修改|调整|变更)/.test(prompt)) {
      const change = memory.changes.at(-1);
      return reply("answer", change ? "V" + change.version + " 的修改需求：" + change.request : "当前版本路径中还没有已应用的修改。");
    }
    let named = targets(prompt, spec);
    const follow = /它|这个模块|这个字段|刚才|上述|那[个些]/.test(prompt);
    if (!named.length && follow) {
      for (const turn of memory.recent.slice().reverse()) {
        named = targets(turn.question, spec);
        if (named.length) break;
      }
    }
    const groups = named.length ? named : spec.collections;
    const focused = groups.flatMap(c => c.fields.filter(f => prompt.includes(f.label) ||
      (follow && memory.lastQuestionControls.includes(f.label))).map(f => ({ c, f })));
    if (focused.length && !/有哪些字段|所有字段|全部字段/.test(prompt)) {
      const types = { text: "文本", textarea: "多行文本", number: "数字", date: "日期", select: "单选", boolean: "开关" };
      return reply("answer", focused.map(({ c, f }) => "「" + c.label + "」中的「" + f.label + "」是" +
        types[f.type] + "字段，" + (f.required ? "保存时必须填写" : "可选填") +
        (f.options?.length ? "，可选值有 " + f.options.join("、") : "") + "。").join("\n"), undefined, true);
    }
    const fields = groups.map(c => c.label + "（" + c.fields.length + "）\n" +
      c.fields.map(f => f.label + (f.required ? " *" : "") + (f.options ? "〔" + f.options.join("、") + "〕" : "")).join("、"));
    return reply("answer", spec.appName + "包含总览和 " + spec.collections.length + " 个模块，可新增、搜索、编辑和删除记录。\n\n"
      + fields.join("\n\n") + "\n\n* 为必填字段。", undefined, true);
  }
  if (!intent && /^(?:发布|上线|恢复|回滚|回退|撤销)/.test(prompt)) {
    return reply("answer", "请在顶部「版本」菜单选择目标版本，再选择恢复草稿或发布。这里不会自动改变线上内容。");
  }
  if (spec.web || intent === "change") return { prompt };
  const named = targets(prompt, spec);
  const adding = requestedField(prompt);
  if (adding && !/模块|集合/.test(adding)) {
    if (!named.length && spec.collections.length > 1) {
      return reply("clarify", "要把「" + adding + "」加到哪个模块？", spec.collections.map(c => c.label));
    }
    const group = named[0] ?? spec.collections[0];
    if (named.length <= 1 && !/删除|去掉|移除|换成|改为|改成/.test(prompt)) {
      if (group.fields.some(f => f.label === adding)) return reply("unchanged", group.label + "中已有「" + adding + "」，未创建新版本。");
      if (group.fields.length >= 8) return reply("unsupported", "每个模块最多 8 个字段。请先精简字段。");
    }
  }
  return { prompt };
}

export function sourceLabel(run: Run) {
  if (run.mode === "restore") return "历史快照";
  if (run.source === "snapshot") return "社区快照";
  if (run.source === "llm") return run.model;
  if (run.source === "rules") return run.model === "本地模板" ? run.model : run.model === "本地引擎" ? "本地规则" : "模型未采用 · 本地规则";
  return undefined;
}

import { journal } from "./chat/journal";

export function conversation(project: Project, runs: Run[], versions = store.listVersions(project.id),
  usage?: Map<string, import("./usage-types").TurnUsage>, includeJournal = true) {
  const byRun = new Map(versions.map(v => [v.runId, v.id]));
  const { turns, originals } = includeJournal ? journal(project.id, usage) : { turns: [] as { ts: number; lines: ChatLine[] }[], originals: new Map<string, {prompt:string;ts:number;progressRef:string}>() };
  for (const r of runs) {
    const complete = r.status === "ready" || r.status === "deployed";
    const link = { runId: r.id, versionId: complete ? byRun.get(r.id) : undefined };
    const lines: ChatLine[] = [{ role: "me", text: originals.get("run:" + r.id)?.prompt ?? r.prompt, ...link }];
    if (complete) {
      const prior = r.summary ? undefined : store.getEvents(r.id).find(e => e.type === "assistant.reply");
      const text = r.summary || (typeof prior?.data.text === "string" && prior.data.text) || "草稿已就绪。";
      lines.push({ role: "ai", text, source: sourceLabel(r), ...(r.usage && { usage: r.usage }), ...link });
    } else if (r.status === "cancelled" || r.status === "failed") {
      lines.push({ role: "ai", text: r.error || "已取消，草稿保持不变。", ...(r.usage && { usage: r.usage }), ...link });
    }
    if (includeJournal && lines[1]?.usage) lines[1].progressRef = originals.get("run:" + r.id)?.progressRef ?? "run:" + r.id;
    turns.push({ ts: originals.get("run:" + r.id)?.ts ?? r.startedAt, lines });
  }
  const notes = store.listExchanges(project.id);
  const current = store.currentClarification(project, notes.at(-1), runs.at(-1));
  notes.forEach((note, i) => {
    const active = i === notes.length - 1 && note === current;
    const original = originals.get("exchange:" + note.id);
    turns.push({ ts: original?.ts ?? note.ts, lines: [
      { role: "me", text: original?.prompt ?? note.prompt },
      { role: "ai", text: note.text, progressRef: original?.progressRef, exchangeKind: note.kind, choices: active ? note.choices : undefined,
        questions: active ? note.questions : undefined, exchangeId: active ? note.id : undefined, source: note.model,
        finishedAt: note.ts, durationMs: note.durationMs, usage: usage?.get("exchange:" + note.id) },
    ] });
  });
  return turns.sort((a, b) => a.ts - b.ts).flatMap(t => t.lines);
}

// 模型只能改动明确指定的模块。重新生成标识会让已有记录无法显示。
export function constrainRevision(before: Spec, after: Spec, input: string): Spec | null {
  const named = targets(input, before);
  const deleting = /删除|移除|去掉|不要|删掉/.test(input);
  const simpleAdd = requestedField(input);
  if (simpleAdd && !deleting && named.length <= 1) {
    const target = named[0] || before.collections[0];
    const candidate = after.collections.find(c => c.name === target.name);
    const additions = candidate?.fields.filter(f => !target.fields.some(old => old.name === f.name || old.label === f.label));
    // 一条消息可能同时要求多个新增字段。只保留明确指定的新增项，原字段沿用原有约束。
    const requested = additions?.filter(f => input.includes(f.label)) ?? [];
    if (!candidate || !requested.some(f => simpleAdd.includes(f.label)) ||
        target.fields.length + requested.length > 8) return null;
    const safe = structuredClone(before);
    const group = safe.collections.find(c => c.name === target.name)!;
    group.fields.push(...requested);
    if (/主题|主色|配色/.test(input)) safe.accent = after.accent;
    return safe;
  }
  for (const original of before.collections) {
    const next = after.collections.find(c => c.name === original.name);
    if (!next && (!deleting || !named.includes(original))) return null;
    if (!next) continue;
    if (!deleting && original.fields.some(old => !next.fields.some(f => f.name === old.name))) return null;
    if (named.length && !named.includes(original) && JSON.stringify(next) !== JSON.stringify(original)) return null;
  }
  return after;
}
