"use client";

import { useState } from "react";
import type { Example } from "../catalog";
import { Icon } from "../StudioIcons";
import StudioDialog from "../StudioDialog";
import { useTrial } from "./useTrial";

const secondary: Record<string, Pick<Example, "columns" | "rows">> = {
  shop: { columns: ["订单编号", "商品", "订单状态"], rows: [
    ["SO-1026", "白釉细口瓶", "待发货"], ["SO-1025", "浅砂手工杯", "已发货"],
  ] },
  gym: { columns: ["会员姓名", "等级", "剩余课时"], rows: [["林晓", "金卡", "10"], ["乔安", "银卡", "5"]] },
  learn: { columns: ["姓名", "课程", "学习状态"], rows: [["张晓", "平面构成", "学习中"], ["夏宁", "设计史", "已结课"]] },
};
const choices: Record<string, string[]> = {
  "订单状态": ["待付款", "待发货", "已发货", "已完成", "已取消"],
  "客户线索/阶段": ["新线索", "已联系", "已报价", "已成交", "已流失"],
  "预约记录/状态": ["待确认", "已确认", "已完成", "已取消"],
  "文章/状态": ["草稿", "审核中", "已发布"],
  "优先级": ["低", "中", "高", "紧急"],
  "学习状态": ["待开课", "学习中", "已结课"],
  "候选人/阶段": ["待筛选", "初面", "复面", "已录用", "未通过"],
  "等级": ["普通", "银卡", "金卡"],
};
type RecordRow = { id: string; cells: string[] };
const valid = (rows: RecordRow[]) => Array.isArray(rows) && rows.every(row =>
  typeof row?.id === "string" && Array.isArray(row.cells) && row.cells.length === 3 &&
  row.cells.every((s: string) => typeof s === "string"));

function display(value: string, field: string) {
  if (/金额|售价/.test(field)) return "¥ " + Number(value.replace(/[¥, ]/g, "")).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  return value;
}

function Records({ item, index }: { item: Example; index: number }) {
  const section = item.sections[index];
  const { columns, rows } = index ? secondary[item.id] : item;
  const initial = rows.map((cells, i) => ({ cells, id: "seed-" + i }));
  const { value: records, update, ready, temporary } = useTrial(item.id + "." + index, initial, valid);
  const [editor, setEditor] = useState<RecordRow | null>(null);
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState<RecordRow | "reset" | null>(null);
  const [notice, setNotice] = useState("");
  const visible = records.filter(row => row.cells.join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const options = columns.map(field => choices[section + "/" + field] || choices[field]);
  const amount = columns.findIndex(field => /金额|库存|课时/.test(field));
  const sum = amount < 0 ? 0 : visible.reduce((n, row) => n + Number(row.cells[amount].replace(/[¥, ]/g, "")), 0);
  const close = () => { setEditor(null); setConfirm(null); };

  return <div className="trial-sheet">
    <div className="trial-toolbar">
      <label className="find"><Icon name="search" size={16}/><input type="search" disabled={!ready} aria-label="搜索记录" placeholder={"搜索" + section}
        value={search} onChange={e => setSearch(e.target.value)} /></label>
      <div className="spacer"/>
      <button className="btn btn-primary" disabled={!ready} onClick={() => {
        setNotice("");
        setEditor({ id: "", cells: columns.map((_, i) => options[i]?.[0] || "") });
      }}><Icon name="plus" size={15}/>新增{section}</button>
    </div>
    <div className="trial-table">
      <table>
        <thead><tr>{columns.map(name => <th key={name}>{name}</th>)}<th>操作</th></tr></thead>
        <tbody>{visible.map(row => <tr key={row.id}>
          {row.cells.map((str, i) => <td key={i} data-field={columns[i]}>
            {options[i] ? <span className="trial-label">{str}</span> : display(str, columns[i])}</td>)}
          <td className="trial-actions">
            <button onClick={() => { setNotice(""); setEditor(row); }}>编辑</button>
            <button onClick={() => setConfirm(row)}>删除</button>
          </td>
        </tr>)}</tbody>
      </table>
      {!visible.length && <p>{search ? "没有匹配的记录" : "还没有记录，可以从新增开始。"}</p>}
    </div>
    <div className="trial-summary">
      <span>{visible.length} 条记录{amount >= 0 &&
        " · " + columns[amount] + "合计 " + display(String(sum), columns[amount])}</span>
      <button className="plain-btn" onClick={() => setConfirm("reset")}><Icon name="refresh" size={14}/>重置示例</button>
    </div>
    <p className="trial-tip">{temporary ? "无法持久保存，刷新页面会丢失更改。" : "体验数据仅保存在此浏览器，请使用虚构信息。"}</p>
    {notice && <small role="status">{notice}</small>}
    {editor && <StudioDialog title={(editor.id ? "编辑" : "新增") + section} close={close}>
      <form className="brief" onSubmit={e => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        const cells = columns.map((_, i) => String(values.get(String(i))).trim());
        if (cells.some(s => !s)) return;
        const record = { id: editor.id || "row-" + Date.now(), cells };
        update(old => editor.id ? old.map(row => row.id === editor.id ? record : row) : [record, ...old]);
        setSearch(""); close();
      }}>
        {columns.map((field, i) => {
          const numeric = /金额|售价|库存|课时/.test(field);
          const price = /金额|售价/.test(field);
          return <label key={field}>{field}
            {options[i] ? <select name={String(i)} defaultValue={editor.cells[i]} required>
              {options[i].map(o => <option key={o}>{o}</option>)}
            </select> : <input name={String(i)} required type={numeric ? "number" : "text"} maxLength={80}
              pattern={numeric ? undefined : ".*\\S.*"} min={numeric && field !== "金额" ? 0 : undefined}
              step={price ? "0.01" : undefined} max={numeric ? 999999999 : undefined}
              defaultValue={numeric ? editor.cells[i].replace(/[¥, ]/g, "") : editor.cells[i]} />}
          </label>;
        })}
        <div className="chips"><button type="button" className="btn" onClick={close}>取消</button>
          <button className="btn btn-primary" type="submit" disabled={!!editor.id && !records.includes(editor)}>保存</button>
        </div>
        {editor.id && !records.includes(editor) && <p>记录已在其他页面更新，请关闭后重新编辑。</p>}
      </form>
    </StudioDialog>}
    {confirm && <StudioDialog title={confirm === "reset" ? "恢复初始示例？" : "删除这条记录？"} close={close}>
      <div className="brief">
        <p>{confirm === "reset" ? "当前模块内的所有体验修改都将丢失。" : confirm.cells[0]}</p>
        <div className="chips"><button className="btn" onClick={close}>取消</button>
          <button className="btn btn-primary" onClick={() => {
            update(old => confirm === "reset" ? initial : old.filter(r => r.id !== confirm.id));
            setSearch(""); setNotice(confirm === "reset" ? "已重置示例" : "已删除"); close();
          }}>确认{confirm === "reset" ? "重置" : "删除"}</button>
        </div>
      </div>
    </StudioDialog>}
  </div>;
}

export default function DataTrial({ item }: { item: Example }) {
  const [index, setIndex] = useState(0);
  return <section className="data-trial" aria-label={item.title}>
    <div className="trial-inner">
      <div className={"trial-banner art " + item.cover}>
        <span>{item.headline.replace("\n", " ")}</span><h2>{item.title}</h2>
      </div>
      <div className="trial-tabs">
        {item.sections.map((s, i) => <button key={s} aria-pressed={index === i} onClick={() => setIndex(i)}>{s}</button>)}
      </div>
      <Records key={index} item={item} index={index}/>
    </div>
  </section>;
}
