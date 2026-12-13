"use client";

import { useEffect, useState } from "react";
import type { Conflict, Protection, Rule } from "@/lib/protection-types";
import { Icon } from "./StudioIcons";
import StudioDialog from "./StudioDialog";

export type ProtectionAction =
  | { action: "propose"; prompt: string }
  | { action: "confirm" | "cancel"; pendingId: string }
  | { action: "remove"; ruleId: string };

type Pending = NonNullable<Protection["pending"]>;
type ActionProps = { disabled: boolean; change: (action: ProtectionAction) => void };

function RuleLabel({ rule }: { rule: Rule }) {
  const badge = rule.kind === "type" ? "固定类型" : rule.kind === "required" ? "保持必填" :
    rule.field ? "保留字段" : "保留模块";
  return <div className="protected-target"><span>{badge}</span><strong>{rule.label}</strong></div>;
}

export function ProtectionCard({ pending, disabled, change, hasProposal }: ActionProps & {
  pending: Pending; hasProposal: boolean;
}) {
  return <section className="protection-card" aria-label="待确认保护规则">
    <div className="rules-heading"><Icon name="shield"/>确认需求保护 <small>{pending.rules.length} 条</small></div>
    <p>{pending.prompt}</p>
    <div className="pending-rules">
      {pending.rules.map(rule => <RuleLabel key={rule.id} rule={rule}/>)}
    </div>
    <small>确认后，修改、恢复和发布都要满足这些规则。保存规则不会新增版本。</small>
    {hasProposal && <small className="risk">确认后，当前修改方案会失效，需要重新提出修改。</small>}
    <div className="chips">
      <button className="btn btn-primary" disabled={disabled || !pending.rules.length}
        onClick={() => change({ action: "confirm", pendingId: pending.id })}>确认保护</button>
      <button className="btn" disabled={disabled} onClick={() => change({ action: "cancel", pendingId: pending.id })}>取消新增</button>
    </div>
  </section>;
}

export function ConflictList({ conflicts }: { conflicts: Conflict[] }) {
  return <ul className="conflict-list">
    {conflicts.map((item, i) => <li key={item.ruleId + i}>{item.message}</li>)}
  </ul>;
}

export function ProtectionDrawer({ protection, error, close, reload, change, disabled, hasProposal, hasDraft }: ActionProps & {
  protection?: Protection; error: string; close: () => void; reload: () => void;
  hasProposal: boolean; hasDraft: boolean;
}) {
  const [prompt, setPrompt] = useState("");
  useEffect(() => { if (protection?.pending) setPrompt(""); }, [protection?.pending]);
  const [selection, setSelection] = useState<{ id: string; revision: number }>();
  const removing = selection?.revision === protection?.revision && protection?.rules.find(rule => rule.id === selection?.id);
  return <StudioDialog title="需求保护" close={close} side>
    <div className="protection-drawer">
      <div className="rules-intro"><Icon name="shield" size={21}/>
        <p>锁定重要模块、字段或类型。影响这些内容的修改会暂停，等你决定如何处理。</p>
      </div>
      {error && <div className="rule-error" role="alert">{error}
        <button className="plain-btn" onClick={reload} disabled={disabled}>重新同步</button>
      </div>}
      {!protection ? !error && <div className="blank" role="status"><i className="spinner"/>读取保护规则…</div> : <>
        {removing ? <section className="remove-rule" aria-label="确认解除保护">
          <strong>只解除这条保护？</strong>
          <RuleLabel rule={removing}/>
          <p>解除不会删除字段或记录。之后的修改将不再受这条规则限制，其他规则继续生效。</p>
          {(hasProposal || protection.pending) && <small>当前待确认的内容可能失效，请重新检查。</small>}
          <div className="chips">
            <button className="btn" disabled={disabled} onClick={() => setSelection(undefined)}>取消</button>
            <button className="btn remove-rule-confirm" disabled={disabled}
              onClick={() => change({ action: "remove", ruleId: removing.id })}>确认解除</button>
          </div>
        </section> : protection.pending ?
          <ProtectionCard pending={protection.pending} disabled={disabled} change={change} hasProposal={hasProposal}/> :
          hasDraft ? <form className="rule-create" onSubmit={e => {
            e.preventDefault();
            if (prompt.trim() && !disabled) change({ action: "propose", prompt: prompt.trim() });
          }}>
            <label htmlFor="protect-input">添加保护规则</label>
            <textarea id="protect-input" rows={3} value={prompt} maxLength={4000}
              placeholder="描述要保留的模块、字段或约束" onChange={e => setPrompt(e.target.value)}/>
            <div>
              <small>先检查规则，确认后才生效。</small>
              <button type="submit" className="btn btn-primary" disabled={disabled || !prompt.trim()}>检查规则</button>
            </div>
          </form> : <p className="muted">应用生成后即可添加保护规则。</p>}
        <section className="active-rules" aria-label="已生效规则">
          <div className="rules-heading">已生效规则<small>{protection.rules.length} 条</small></div>
          {protection.rules.length === 0 && <p>暂无保护规则。也可以在项目对话中直接描述要保留的内容。</p>}
          {protection.rules.map(rule => <div className="active-rule" key={rule.id}>
            <RuleLabel rule={rule}/>
            <button className="plain-btn" aria-label={"解除保护：" + rule.label} disabled={disabled || !!removing}
              onClick={() => setSelection({ id: rule.id, revision: protection.revision })}>解除</button>
          </div>)}
        </section>
      </>}
    </div>
  </StudioDialog>;
}
