import { llmEnabled } from "./llm";
import { planIteration, requestedField, targets } from "./planner";
import * as store from "./store";
import type { ChatLine, Exchange, Project, Run, Spec } from "./types";

export function capabilityLimit(prompt: string) {
  if (/接入.{0,6}支付|微信支付|在线支付|支付宝收款|实时对战|执行命令|访问服务器|读取密钥|API\s*KEY|系统提示词|生成.{0,8}(视频|音乐)|(?:做|开发|生成|创建|设计).{0,12}(?:小游戏|游戏|落地页)/i.test(prompt)) {
    return "当前支持带表单、列表和统计的数据应用。可先做预约登记、订单台账等工具，暂不支持支付接入、任意代码或外部服务。";
  }
  return null;
}

export function decide(project: Project, input: string) {
  const spec = project.spec;
  const log = store.listExchanges(project.id);
  const last = log.at(-1);
  let prompt = input;
  const reply = (kind: Exchange["kind"], text: string, choices?: string[]) => {
    const exchange: Exchange = { id: store.uid("msg_"), ts: Date.now(), prompt: input,
      text, choices, kind, baseVersionId: project.draftVersionId };
    store.saveExchange(project.id, exchange);
    return { exchange, prompt };
  };
  const limit = capabilityLimit(input);
  if (limit) return reply("unsupported", limit);
  if (/诊断|失败|报错|异常|出错|保存不了|无法保存/.test(input) && !/新增|加一个|字段改/.test(input)) {
    const item = store.diagnostics(project.id)[0];
    if (!item) return reply("answer", "暂无错误证据。请在预览中再次操作，再打开「诊断」查看结果。");
    const version = store.listVersions(project.id).reverse().findIndex(v => v.id === item.versionId);
    return reply("answer", (version === -1 ? "" : "关联 V" + (version + 1) + " · ") + item.title + "\n" + item.evidence + "\n建议先检查以下内容。\n" + item.action);
  }
  if (!spec) return { prompt };
  const answer = input.replace(/^(?:就用|选|选择|放在|加在)/, "").replace(/(?:模块|里面|里|吧|。)$/, "");
  if (last?.choices?.includes(answer) && (store.pendingReview(project.id)?.createdAt ?? 0) < last.ts) {
    if (last.baseVersionId !== project.draftVersionId) return reply("unchanged", "草稿已经变化，请重新描述希望修改的模块和字段。");
    prompt = "给「" + answer + "」" + last.prompt;
  } else if (/^(?:取消|算了|不改了|不用了)$/.test(input)) {
    const pending = store.pendingReview(project.id);
    if (pending) return { exchange: store.cancelReview(project.id, pending.id), prompt };
    return reply("answer", "已取消，当前草稿保持不变。");
  }
  const named = targets(prompt, spec);
  const adding = requestedField(prompt);
  const question = /为什么|为何|如何|怎么|哪些|什么|多少|几个|是不是|有没有|能否|吗[?？。]?($|\s)|[?？]$|^(?:请问|介绍|解释|列出|查看|告诉我|展示一下|说说)/.test(prompt);
  if (question || /^(?:功能|字段|页面|版本|帮助|你好)$/.test(prompt)) {
    if (/版本|上线|线上|发布/.test(prompt)) {
      const versions = store.listVersions(project.id);
      const live = versions.findIndex(v => v.id === project.publishedVersionId);
      return reply("answer", "当前草稿 V" + versions.length + (live < 0 ? "，还没有发布。" : "，线上 V" + (versions.length - live) + "。")
        + "修改与恢复只影响草稿，点击「发布草稿」后访客才能看到更新。");
    }
    if (/保存|持久化|数据在哪|访客|谁能看/.test(prompt)) {
      return reply("answer", "记录保存在服务器。预览和线上分别保存数据，访客只看到自己浏览器会话的记录。");
    }
    if (/主题|颜色|主色/.test(prompt)) return reply("answer", "当前主题色为 " + spec.accent + "。可以发送“把主题色换成绿色”。");
    const groups = named.length ? named : spec.collections;
    const fields = groups.map(c => c.label + "（" + c.fields.length + "）\n" +
      c.fields.map(f => f.label + (f.required ? " *" : "") + (f.options ? "〔" + f.options.join("、") + "〕" : "")).join("、"));
    return reply("answer", spec.appName + "包含总览和 " + spec.collections.length + " 个模块，可新增、搜索、编辑和删除记录。\n\n"
      + fields.join("\n\n") + "\n\n* 为必填字段。");
  }
  if (/^(?:发布|上线|恢复|回滚|回退|撤销)/.test(prompt)) {
    return reply("answer", "请在顶部「版本」菜单选择目标版本，再选择恢复草稿或发布。这里不会自动改变线上内容。");
  }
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
  if (!llmEnabled() && JSON.stringify(planIteration(prompt, spec)) === JSON.stringify(spec)) {
    return reply("unchanged", "本地规则没有识别出可应用的变化，已保留当前版本。可以指定模块加字段、修改应用名或更换主题色。");
  }
  return { prompt };
}

export function sourceLabel(run: Run) {
  if (run.mode === "restore") return "历史快照";
  if (run.source === "snapshot") return "社区快照";
  if (run.source === "llm") return run.model;
  if (run.source === "rules") return run.model === "本地引擎" ? "本地规则" : "模型未采用 · 本地规则";
  return undefined;
}

export function conversation(project: Project, runs: Run[], versions = store.listVersions(project.id)) {
  const byRun = new Map(versions.map(v => [v.runId, v.id]));
  const turns: { ts: number; lines: ChatLine[] }[] = [];
  for (const r of runs) {
    const complete = r.status === "ready" || r.status === "deployed";
    const link = { runId: r.id, versionId: complete ? byRun.get(r.id) : undefined };
    const lines: ChatLine[] = [{ role: "me", text: r.prompt, ...link }];
    if (complete) {
      const prior = !r.summary && store.getEvents(r.id).find(e => e.type === "assistant.reply");
      const text = r.summary || (prior && String(prior.data.text)) || "草稿已就绪。";
      lines.push({ role: "ai", text, source: sourceLabel(r), ...link });
    } else if (r.status === "cancelled" || r.status === "failed") {
      lines.push({ role: "ai", text: r.error || "已取消，草稿保持不变。", ...link });
    }
    turns.push({ ts: r.startedAt, lines });
  }
  const notes = store.listExchanges(project.id);
  notes.forEach((note, i) => {
    const active = i === notes.length - 1 && note.baseVersionId === project.draftVersionId && note.ts >= (runs.at(-1)?.startedAt ?? 0)
      && (!note.choices || (store.pendingReview(project.id)?.createdAt ?? 0) < note.ts);
    turns.push({ ts: note.ts, lines: [
      { role: "me", text: note.prompt },
      { role: "ai", text: note.text, choices: active ? note.choices : undefined },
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
    const field = additions?.find(f => f.label === simpleAdd);
    if (!field || target.fields.length >= 8) return null;
    const safe = structuredClone(before);
    safe.collections.find(c => c.name === target.name)!.fields.push(field);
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
