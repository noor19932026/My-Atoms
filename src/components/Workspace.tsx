"use client";
import { ChatFiles, useChatFiles } from "./ChatFiles";

import { appPath } from "@/lib/app-path";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodePane from "./CodePane";
import PreviewPane from "./PreviewPane";
import VisualCompare from "./VisualCompare";
import VisualCheck, { type VisualAttachment } from "./VisualCheck";
import RuntimeService from "./RuntimeService";
import ProjectMemory from "./agent/ProjectMemory";
import { useOutbox } from "./agent/useOutbox";
import TurnProgress, { TurnHistory } from "./agent/TurnProgress";
import RequestCard from "./agent/RequestCard";
import { WorkControls, WorkProgress } from "./agent/WorkActivity";
import { useWorkActivity, type Ticket, type PartialResult } from "./agent/useWorkActivity";
import DebugCard, { DebugMode } from "./debug/DebugCard";
import { diagnosisQuestion } from "./debug/Diagnosis";
import type { DebugEvidence } from "@/lib/debug/types";
import { useDebug, type Mode } from "./debug/useDebug";
import { usePreviewLogs } from "./usePreviewLogs";
import type { RuntimeFrame, RuntimeLog } from "@/lib/preview-log";
import type { ChatLine, Diagnostic, Project, Run, RunEvent } from "@/lib/types";
import type { TurnUsage } from "@/lib/usage-types";
import type { Conflict, Protection } from "@/lib/protection-types";
import type { Proposal } from "@/lib/review";
import { ConflictList, ProtectionCard, ProtectionDrawer, type ProtectionAction } from "./ProtectionPanel";
import HistoryPreview from "./HistoryPreview";
import { ComparePanel, DiagnosticPanel, ProposalCard, type ReviewAction } from "./ReviewPanels";
import { STATUS, RequestFeedback, TaskSteps, VersionCard, linkResults } from "./RunHistory";
import type { VersionLite } from "./RunHistory";
import InviteControl from "./InviteControl";
import { MessageFooter, TurnUsageDetails, UserMessage } from "./MessageFooter";
import { Icon, Mark } from "./StudioIcons";
import StudioDialog from "./StudioDialog";
import ShareDialog from "./community/ShareDialog";
import CopyLink from "./community/CopyLink";
import { webLabels, webOrigin } from "./WebShowcase";
import { projectTitle, rememberProject } from "./studioState";
import { AnswerActions, Questions, useAnswers } from "./design/Question";
import { requestId } from "./design/client";
import { Issue, Reply, RejectedMessage, messageIssue } from "./chat/Feedback";
import feedbackStyles from "./chat/Feedback.module.css";
import Acceptance from "./acceptance/Acceptance";
import { appliedState } from "./acceptance/repair";
import RepairStatus from "./acceptance/RepairStatus";

const TERMINAL = new Set(["ready", "failed", "cancelled", "deployed"]);
type MessageReference = { kind: "history"; ref: string; number: number } | { kind: "visual"; attachment: VisualAttachment };
const tools = [
  ["preview", "预览", "eye"], ["code", "代码", "code"],
  ["compare", "对比", "compare"], ["diagnose", "诊断", "pulse"],
] as const;

export default function Workspace(props: {
  project: Project;
  initialFiles: Record<string, string>;
  initialVersions: VersionLite[];
  initialRun: Run | null;
  initialRuns: Run[];
  visionEnabled?: boolean;
  initialHistory: ChatLine[];
  pendingMessage?: string;
  initialProposal: Proposal | null;
  capabilities: { compare: boolean; diagnostics: boolean };
  initialDiagnostics: Diagnostic[];
  modelEnabled: boolean;
  access?: import("@/lib/invite").InviteAccess;
  readOnlyAgent?: boolean;
  allowReproduction?: boolean;
  initialEvents: RunEvent[];
  initialPreviewUrl: string | null;
}) {
  const viewer = props.access === "viewer";
  const [project, setProject] = useState(props.project);
  const web = project.spec?.web;
  const dataApp = !!project.spec && !web;
  const [files, setFiles] = useState(props.initialFiles);
  const [versions, setVersions] = useState(props.initialVersions);
  const [run, setRun] = useState(props.initialRun);
  const [events, setEvents] = useState(props.initialEvents);
  const eventCursor = useRef({ runId: props.initialRun?.id, seq: props.initialEvents.at(-1)?.seq ?? 0 });
  const refreshId = useRef(0);
  const [messages, setMessages] = useState(props.initialHistory);
  const [tab, setTab] = useState<"preview" | "code" | "compare" | "diagnose">("preview");
  const [capabilities, setCapabilities] = useState(viewer ? { ...props.capabilities, diagnostics: false } : props.capabilities);
  const [protection, setProtection] = useState<Protection>();
  const [protecting, setProtecting] = useState(false);
  const [ruleError, setRuleError] = useState("");
  const [blocked, setBlocked] = useState<{ reason: string; conflicts: Conflict[] }>();
  const [past, setPast] = useState<{ version: VersionLite; number: number }>();
  const protectionRequest = useRef(0);
  const [proposal, setProposal] = useState(props.initialProposal);
  const [confirming, setConfirming] = useState(false);
  const [diagnostics, setDiagnostics] = useState(props.initialDiagnostics);
  const logScope = capabilities.diagnostics && project.draftVersionId ? project.id + ":" + project.draftVersionId : undefined;
  const { logs, addLog, clearLogs } = usePreviewLogs(logScope);
  const sentPreviewEvidence = useRef({ scope: logScope, keys: new Set<string>() });
  const [location, setLocation] = useState<{ scope?: string; frame: RuntimeFrame; jump?: number }>();
  const [recheck, setRecheck] = useState(false);
  const [from, setFrom] = useState<string>();
  const [reload, setReload] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [input, setInput] = useState("");
  const [reference, setReference] = useState<MessageReference>();
  const submission = useRef<{ key: string; id: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [sending, setSending] = useState("");
  const responding = !!sending;
  const [revision, setRevision] = useState<{ id:string; kind:"run"|"debug"; text:string }>();
  const [tracking, setTracking] = useState(props.pendingMessage);
  const posting = useRef(false);
  const [discuss, setDiscuss] = useState<boolean>();
  const [skipped, setSkipped] = useState<string>();
  const [messageError, setMessageError] = useState<ReturnType<typeof messageIssue>>();
  const [failedUsage, setFailedUsage] = useState<TurnUsage>();
  const [sharing, setSharing] = useState(false);
  const [release, setRelease] = useState<{ version: number; url: string; copied: boolean }>();
  const [menu, setMenu] = useState(false);
  const [focus, setFocus] = useState(false);
  const [reading, setReading] = useState(false);
  const [checkingTask, setCheckingTask] = useState(false);
  const taskOpen = !!(props.readOnlyAgent && project.draftVersionId && checkingTask);
  const [runs, setRuns] = useState(props.initialRuns);
  const [projectMenu, setProjectMenu] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [activity, setActivity] = useState(false);
  const [pickLive, setPickLive] = useState(false);
  const [visual, setVisual] = useState<string>();
  const [otherProjects, setOtherProjects] = useState<Project[]>([]);
  const [toast, setToast] = useState("");
  const [disconnected, setDisconnected] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const running = !!run && !TERMINAL.has(run.status);
  const [mode, setMode] = useState<Mode>("auto");
  const [issueId, setIssueId] = useState<string>();
  const [loadedVersion, setLoadedVersion] = useState<string>();
  const last = messages.at(-1);
  const actionable = messages.findLast(line => !line.journal || line.journal.state === "done");
  const turn = props.modelEnabled && actionable?.role === "ai" ? actionable : undefined;
  const questions = turn?.questions?.length ? turn.questions : turn?.choices?.length
    ? [{ id: "module", question: turn.text, options: turn.choices }] : [];
  const scope = `${project.id}:${project.draftVersionId}:${turn?.exchangeId ?? messages.length}`;
  const answering = !!questions.length && skipped !== scope;
  const draft = useAnswers(scope, answering ? questions : [], input);
  const debugMode = !questions.length && project.draftVersionId ? mode : "auto";
  const discussing = debugMode === "auto" && !!project.spec && !answering && discuss === true;
  const manual = answering || discussing || debugMode !== "auto";
  const repairBlocked = !web ? "数据应用使用平台固定代码，暂不支持自动修复。请根据诊断建议检查数据和授权。" :
    !props.modelEnabled ? "模型未配置，暂时无法生成修复方案。" :
    proposal ? "已有待确认方案，请先应用或取消，再从当前草稿发起修复。" :
    questions.length ? "请先回答对话中的问题，再从当前草稿发起修复。" :
    running ? "请等待当前任务结束后重新预览。" : undefined;
  const projectUrl = appPath("/api/projects/" + project.id);
  const uploads = useChatFiles("project:" + project.slug);
  const outbox = useOutbox(projectUrl, viewer);
  const liveIndex = versions.findIndex(v => v.id === project.publishedVersionId);
  const versionNumber = (id: string) => versions.length - versions.findIndex(v => v.id === id);
  const liveLabel = liveIndex < 0 ? "未发布" : "线上 V" + (versions.length - liveIndex);
  const preview = project.draftVersionId
    ? appPath("/api/preview/" + project.id + "?v=" + project.draftVersionId)
    : props.initialPreviewUrl && appPath(props.initialPreviewUrl);
  const showError = useCallback((error: unknown) => {
    setToast(error instanceof Error ? error.message : "操作失败，请重试");
  }, []);

  const applyProtection = useCallback((next: Protection) => {
    protectionRequest.current++;
    setProtection(next);
    setProposal(current => current && (current.ruleRevision ?? 0) !== next.revision ? null : current);
    setRuleError("");
  }, []);

  const readProtection = useCallback(async () => {
    const request = ++protectionRequest.current;
    try {
      const res = await fetch(projectUrl + "/protection", { cache: "no-store" });
      if (!res.ok) throw Error();
      const data: { protection: Protection } = await res.json();
      if (request === protectionRequest.current) applyProtection(data.protection);
    } catch {
      if (request === protectionRequest.current) setRuleError("暂时无法读取保护规则。");
    }
  }, [projectUrl, applyProtection]);

  useEffect(() => {
    if (dataApp) void readProtection();
  }, [readProtection, dataApp]);
  function manageRules() {
    setBlocked(undefined);
    setSharing(false);
    setToast("");
    setProtecting(true);
    void readProtection();
  }

  const refresh = useCallback(async () => {
    const request = ++refreshId.current;
    const res = await fetch(projectUrl, { cache: "no-store" });
    if (!res.ok) throw new Error("工作台同步失败，请刷新页面");
    const data = await res.json();
    const latest: Run | null = data.runs.at(-1) || null;
    const seq = data.events.at(-1)?.seq ?? 0;
    if (request !== refreshId.current || (latest?.id === eventCursor.current.runId && seq < eventCursor.current.seq)) return;
    eventCursor.current = { runId: latest?.id, seq };
    setDisconnected(false);
    setProject(data.project);
    setFiles(data.files);
    setVersions(data.versions);
    setMessages(data.history);
    setProposal(data.proposal);
    if (data.protection) applyProtection(data.protection);
    if (data.capabilities) {
      const next = viewer ? { ...data.capabilities, diagnostics: false } : data.capabilities;
      setCapabilities(next);
      setTab(value => (value === "compare" && !next.compare || value === "diagnose" && !next.diagnostics) ? "preview" : value);
    }
    setDiagnostics(data.diagnostics ?? []);
    setEvents(data.events);
    setRuns(data.runs);
    setRun(latest);
  }, [projectUrl, applyProtection]);

  const debug = useDebug(projectUrl, project.draftVersionId, refresh);
  const releaseRequest = useCallback(() => {
    // An associated message, cancellation or newer revision now owns the pending turn.
    refreshId.current++;
    posting.current = false;
    submission.current = undefined;
    setSending("");
    setTracking(undefined);
    setBusy(false);
    setReference(old => old?.kind === "visual" ? undefined : old);
  }, []);
  const syncActivity = useCallback(async () => {
    await refresh();
    setRecheck(false);
  }, [refresh]);
  const work = useWorkActivity(projectUrl, project.draftVersionId, releaseRequest, syncActivity);
  const watched = !viewer && (work.followId ? "message:" + work.followId : tracking ? "message:" + tracking :
    debug.busy && debug.job ? "debug:" + debug.job.id : running && run ? "run:" + run.id :
    work.task ? "message:" + work.task.requestId : undefined);
  const collaborating = !!work.task && !running && !debug.busy;
  const locked = viewer || busy || running || debug.busy || !!work.task;
  const canRebuild = props.modelEnabled && !locked && !proposal && !questions.length &&
    !protection?.pending && !!project.draftVersionId;
  const visualContext = reference?.kind === "visual" ? reference.attachment.context : undefined;
  const referenceChanged = !!reference && (proposal || questions.length || manual ||
    (reference.kind === "visual" ? reference.attachment.context.versionId !== project.draftVersionId :
      !versions.some(v => v.id === reference.ref) || reference.ref === project.draftVersionId));
  const canReproduce = props.allowReproduction && props.modelEnabled && !!project.spec &&
    !proposal && !questions.length && !locked && !debug.issue && !protection?.pending && !reference;
  function prepareReproduction() {
    if (!canReproduce || posting.current) return;
    setCheckingTask(false);
    setDiscuss(false);
    setMode("reproduce");
    setIssueId(undefined);
    if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }
  const askingDiagnosis = !!debug.job?.diagnosis && debug.job.baseVersionId === project.draftVersionId &&
    draft.message === diagnosisQuestion && debugMode === "auto" && !manual;
  const canPick = !locked && !proposal && !manual && !questions.length && reference?.kind !== "history";
  const canSend = !uploads.pending && !(uploads.payload && debugMode !== "auto") &&
    (props.modelEnabled || askingDiagnosis) && !locked && !!draft.message && draft.message.length <= 4000 &&
    !(debugMode !== "auto" && proposal) && !referenceChanged;
  const debugMismatch = !!proposal?.debugJobId && (debug.job?.id !== proposal.debugJobId ||
    debug.job.status !== "pending_confirmation" || debug.job.proposalId !== proposal.id ||
    debug.job.baseVersionId !== project.draftVersionId || proposal.baseVersionId !== project.draftVersionId);
  function canLocateDiagnosis({ file, line, column }: NonNullable<DebugEvidence["location"]>) {
    if (!Object.hasOwn(files, file) || !Number.isSafeInteger(line) || line < 1) return false;
    const source = files[file].split(/\r?\n/)[line - 1];
    return source !== undefined && (column === undefined ||
      (Number.isSafeInteger(column) && column > 0 && column <= source.length + 1));
  }

  useEffect(() => {
    setMode("auto");
    setIssueId(undefined);
  }, [project.draftVersionId, project.id]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const panel = chatRef.current;
    if (!panel) return;
    const latest = last?.exchangeKind && last.exchangeKind !== "clarify" && (proposal || debug.job) &&
      (last.finishedAt ?? 0) >= Math.max(proposal?.createdAt ?? 0, debug.job?.finishedAt ?? debug.job?.startedAt ?? 0) &&
      !responding && !busy && !release;
    const first = panel.querySelector(latest ? "[data-latest-reply]" : ".design-question");
    if (work.task || work.partial || work.error) {
      panel.querySelector("[data-activity]")?.scrollIntoView({ block: "nearest" });
    } else if (messageError) {
      panel.querySelector(".request-error")?.scrollIntoView({ block: "nearest" });
    } else if (first) {
      panel.scrollTop += first.getBoundingClientRect().top - panel.getBoundingClientRect().top - 12;
    } else {
      panel.scrollTop = panel.scrollHeight;
      if (!responding && !protection?.pending) {
        const target = panel.querySelector(".proposal-blocked") ?? panel.querySelector(".proposal-actions");
        target?.scrollIntoView({ block: "nearest" });
      }
    }
  }, [messages, last, busy, running, responding, messageError, focus, reading, answering, proposal, recheck, protection?.pending?.id,
    protection?.revision, release, debug.job?.id, debug.job?.status, work.task?.requestId, work.task?.status,
    work.partial, work.error, work.answer, work.notice]);

  useEffect(() => {
    if ((work.task || work.partial) && window.matchMedia("(max-width: 820px)").matches) setReading(true);
  }, [work.task?.requestId, work.partial]);

  useEffect(() => {
    rememberProject(props.project.id);
    const url = new URL(window.location.href);
    if (url.searchParams.get("share") === "1") {
      if (!viewer) setSharing(true);
      url.searchParams.delete("share");
      window.history.replaceState(null, "", url);
    }
  }, [props.project.id, viewer]);
  useEffect(() => {
    if (!projectMenu) return;
    const controller = new AbortController();
    void fetch(appPath("/api/projects"), { cache: "no-store", signal: controller.signal })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setOtherProjects(data.projects.filter((p: Project) => p.id !== props.project.id)); })
      .catch(() => { if (!controller.signal.aborted) setToast("未能读取其他项目"); });
    return () => controller.abort();
  }, [projectMenu, props.project.id]);

  const activeId = running ? run.id : null;
  useEffect(() => {
    if (!activeId) return;
    const stream = new EventSource(appPath("/api/runs/" + activeId + "/stream"));
    let closed = false;
    stream.onopen = () => setDisconnected(false);
    stream.onerror = () => setDisconnected(true);
    stream.onmessage = (message) => {
      if (closed || activeId !== eventCursor.current.runId) return;
      const ev: RunEvent = JSON.parse(message.data);
      // Ignore replay before it can change the tab, status or trigger a second refresh.
      if (ev.seq > eventCursor.current.seq) {
        eventCursor.current.seq = ev.seq;
        setEvents(prev => [...prev, ev]);
      } else if (ev.type !== "run.done") {
        return;
      }
      // A snapshot may already contain run.done while its status still says running.
      // Even then, close this stream once and load the committed version.
      if (ev.type === "run.status" && !TERMINAL.has(String(ev.data.status))) {
        setRun(prev => prev && { ...prev, status: ev.data.status as Run["status"] });
      }
      if (ev.type === "preview.ready") { setReading(false); setTab("preview"); }
      if (ev.type === "run.done") {
        closed = true;
        stream.close();
        setDisconnected(false);
        void refresh().catch(err => { setDisconnected(true); showError(err); });
      }
    };
    return () => { closed = true; stream.close(); };
  }, [activeId, refresh, showError]);

  async function post(url: string, payload: object, blockedTitle = "请先处理以下冲突", ticket?: Ticket) {
    const res = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (ticket && !ticket.current) return;
    if (!data) throw new Error("未收到可核对的响应，请同步后再试。");
    if (!res.ok) {
      if (ticket || url === projectUrl + "/runs" || url === projectUrl + "/debug") setFailedUsage(data.usage);
      if (ticket && data.partial) return data;
      if (res.status === 409 && data.code !== "in_progress") {
        if (data.conflicts?.length) setBlocked({ reason: blockedTitle, conflicts: data.conflicts });
        await refresh();
        setRecheck(!!data.recheck);
      }
      throw new RejectedMessage(res.status, typeof data.error === "string" ? data.error : "操作失败，请重试", data.code);
    }
    return data;
  }

  async function changeProtection(command: ProtectionAction) {
    if (!protection || locked) return;
    setBusy(true);
    setRuleError("");
    try {
      const data = await post(projectUrl + "/protection", { ...command, expectedRevision: protection.revision });
      applyProtection(data.protection);
      await refresh();
      setRecheck(false);
      if (command.action !== "propose" && !protecting) {
        setToast(command.action === "cancel" ? "已取消新增保护" : "保护规则已生效");
      }
    } catch (e) {
      if (protecting) setRuleError(e instanceof Error ? e.message : "保存失败，请重新同步。");
      else showError(e);
    } finally { setBusy(false); }
  }

  const report = useCallback(async (status: number, reason?: string) => {
    if (!capabilities.diagnostics || !project.draftVersionId) return;
    try {
      const response = await fetch(projectUrl + "/diagnostics", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "report", status, reason, versionId: project.draftVersionId }),
      });
      if (response.ok) setDiagnostics((await response.json()).diagnostics);
    } catch { setToast("无法连接诊断服务，请检查网络"); }
  }, [projectUrl, project.draftVersionId, capabilities.diagnostics]);

  async function sendPreviewEvidence() {
    const versionId = project.draftVersionId;
    if (!versionId || !logScope || !capabilities.diagnostics) return;
    if (sentPreviewEvidence.current.scope !== logScope)
      sentPreviewEvidence.current = { scope: logScope, keys: new Set() };
    const { keys } = sentPreviewEvidence.current;
    const unique = new Map<string, { kind: RuntimeLog["kind"]; frames: Pick<RuntimeFrame, "file" | "line" | "column">[] }>();
    for (const entry of logs) {
      if (entry.level !== "error" || entry.kind === "ready" || Date.now() - entry.ts > 15 * 60_000) continue;
      const frames = entry.frames.filter(frame => frame.file.startsWith("src/")).slice(0, 3)
        .map(({ file, line, column }) => ({ file, line, column }));
      const id = JSON.stringify([entry.kind, frames]);
      if (!keys.has(id)) unique.set(id, { kind: entry.kind, frames });
      if (unique.size >= 3) break;
    }
    // 只上传本版位置和分类。日志原文、函数名与参数保留在浏览器标签页。
    await Promise.allSettled([...unique].map(async ([id, payload]) => {
      const result = await fetch(projectUrl + "/diagnostics", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(1800),
        body: JSON.stringify({ action: "runtime-report", versionId, ...payload }),
      });
      if (result.ok) keys.add(id);
    }));
  }

  async function requestRepair(log: RuntimeLog) {
    if (repairBlocked || locked || posting.current || !logScope || log.level !== "error") {
      throw new Error(repairBlocked || "请等待当前请求完成后再试。");
    }
    posting.current = true;
    setBusy(true);
    setRepairing(true);
    setMessageError(undefined);
    setToast("");
    try {
      const { kind, level, message, frames } = log;
      const data = await post(projectUrl + "/diagnostics", {
        action: "repair", versionId: project.draftVersionId, consent: true,
        log: { kind, level, message, frames: frames.map(({ file, line, column }) => ({ file, line, column })) },
      });
      if (!data.proposal?.repair || data.proposal.baseVersionId !== project.draftVersionId) {
        throw new Error("修复方案与当前草稿不符，请刷新工作台。");
      }
      setProposal(data.proposal);
      setRecheck(false);
      setRelease(undefined);
      setFocus(false);
      setReading(window.matchMedia("(max-width: 820px)").matches);
      setToast("修复候选已生成，请先核对复测结果和代码差异。");
    } finally {
      posting.current = false;
      setRepairing(false);
      setBusy(false);
    }
  }

  function inspect(version: VersionLite) {
    setReading(false);
    setMenu(false);
    if (version.id === project.draftVersionId) setTab("preview");
    else setPast({ version, number: versionNumber(version.id) });
  }

  function compare(version?: string) {
    if (!capabilities.compare) return;
    setReading(false);
    setMenu(false);
    setFrom(version);
    setTab("compare");
  }

  function followRun(task: Run) {
    refreshId.current++;
    eventCursor.current = { runId: task.id, seq: 0 };
    setDisconnected(false);
    setMessages(lines => [
      ...lines,
      { role: "me", text: task.prompt, runId: task.id },
    ]);
    setEvents([]);
    setRun(task);
  }

  async function review(action: ReviewAction, resume = false) {
    if (!proposal || locked || posting.current || (action === "confirm" && (proposal.conflicts?.length || debugMismatch))) return;
    posting.current = true;
    setBusy(true);
    setConfirming(action === "confirm");
    try {
      const data = await post(projectUrl + "/proposals/" + proposal.id, { action });
      if (proposal.debugJobId) debug.sync();
      setRecheck(false);
      if (data.run && !data.replay && !TERMINAL.has(data.run.status)) {
        setProposal(null);
        followRun(data.run);
      } else {
        await refresh();
        if (action === "cancel") {
          if (resume) {
            setInput(previous => previous.trim() ? previous : proposal.prompt);
            setMode("auto");
            setDiscuss(false);
            setIssueId(undefined);
            if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
            inputRef.current?.focus();
          }
          setToast(resume ? "草稿未改变。可编辑输入框里的需求后重新发送。" : "已取消，草稿未改变");
        }
        if (action === "adjust" && data.proposal) setToast("方案已调整，请确认保留的修改");
      }
    } catch (error) { showError(error); } finally { posting.current = false; setBusy(false); setConfirming(false); }
  }

  async function replayDebug() {
    const job = debug.job;
    if (!job?.plan || posting.current || locked || proposal || project.draftVersionId !== job.baseVersionId) return;
    posting.current = true;
    setBusy(true);
    try {
      await sendPreviewEvidence();
      const data = await post(projectUrl + "/debug", {
        prompt: job.prompt, ...debug.payload("reproduce", job.prompt, job.issueId),
      });
      if (!data.debugJob) throw new Error("未收到复现任务，请重新同步。");
      debug.accepted(data.debugJob);
    } catch (error) { showError(error); } finally { posting.current = false; setBusy(false); }
  }

  async function takeBack() {
    if (!revision || busy || posting.current || viewer) return;
    setBusy(true);
    try {
      if (revision.kind==="run") {
        const res=await post(appPath("/api/runs/"+revision.id+"/cancel"),{});
        if (!res.ok) throw Error("任务已经结束，请核对结果。");
      } else {
        if (revision.id!==debug.job?.id || !debug.busy) throw Error("调试状态已变化，请同步最新结果。");
        const res=await post(projectUrl+"/debug/"+revision.id+"/cancel",{});
        if (res.debugJob?.status!=="cancelled") throw Error("调试已经结束，请核对结果。");
        debug.accepted(res.debugJob);
      }
      setInput(revision.text);
      setReference(undefined);
      setDiscuss(false);
      setMode("auto");
      setRevision(undefined);
      setToast("旧任务已停止，核对输入后发送新要求。");
      await refresh();
      inputRef.current?.focus();
    } catch (error) { showError(error); }
    finally { setBusy(false); }
  }

  async function send(partial?: PartialResult, direct?: { text:string; attachment:VisualAttachment }) {
    if (posting.current || (direct ? locked || !!proposal || manual || !!questions.length || !props.modelEnabled ||
        direct.attachment.context.versionId!==project.draftVersionId || !!uploads.payload || !direct.text.trim() || direct.text.length>4000 :
        partial ? !canRebuild || partial !== work.partial || !partial.keep.length : !canSend)) return;
    posting.current = true;
    const prompt = direct?.text ?? (partial ? partial.keep.join("\n") : draft.message);
    const explicit = !partial && debugMode !== "auto";
    const options = answering ? { replyTo: turn?.exchangeId } : { discuss: discussing };
    const baseVersionId = project.draftVersionId;
    const view = !direct && reference?.kind === "history" ? { kind: "history", ref: reference.ref } :
      proposal ? { kind: "candidate", ref: proposal.id } :
        baseVersionId ? { kind: "draft", ref: baseVersionId } : undefined;
    const body = partial ? { prompt, baseVersionId, partialRef: partial.ref } : { prompt, ...options, view, visualContext:direct?.attachment.context ?? visualContext,
      ...(!discussing && !questions.length && baseVersionId && view?.kind !== "history" &&
        { baseVersionId, debug: true }) };
    // A changed view, attachment or adoption choice is a different submission, even with identical text.
    const key = JSON.stringify([body, partial ? "" : uploads.active.key]);
    if (!explicit && submission.current?.key !== key) submission.current = { key, id: requestId() };
    const ticket = !explicit && submission.current && baseVersionId ? work.start(submission.current.id) : undefined;
    setBusy(true);
    setToast("");
    setRelease(undefined);
    setSending(prompt);
    const command = explicit ? debug.payload(debugMode, prompt, issueId) : undefined;
    const sentId = command ? "debug_" + command.requestId : submission.current?.id;
    setTracking(sentId);
    outbox.remember(sentId,prompt);
    setMessageError(undefined);
    setFailedUsage(undefined);
    if (!manual && !partial) setInput("");
    let accepted = false;
    try {
      if (explicit || (!partial && askingDiagnosis)) await sendPreviewEvidence();
      const data = await post(projectUrl + (explicit ? "/debug" : "/runs"),
        explicit ? { prompt, ...command } :
          { ...body, attachments: partial ? undefined : uploads.payload, requestId: submission.current?.id }, undefined, ticket);
      if (!partial && !explicit && data && !data.partial) uploads.sent();
      outbox.clear(sentId);
      if (ticket && !ticket.current) return;
      if (ticket && data.partial) {
        work.done(ticket, data.partial, data.error);
        void refresh().catch(showError);
        submission.current = undefined;
        if (!partial && !manual) setInput(previous => previous || input);
        return;
      }
      if (!data.proposal && !data.exchange && !data.protection && !data.run && !data.debugJob) throw new Error("未收到处理结果");
      debug.accepted(data.debugJob);
      submission.current = undefined;
      if ((direct || visualContext) && !partial) setReference(undefined);
      setMode("auto");
      setIssueId(undefined);
      accepted = true;
      if (manual && !partial) setInput("");
      draft.clear();
      setDiscuss(undefined);
      setSkipped(undefined);
      if (data.protection) applyProtection(data.protection);
      if (data.debugJob) {
        if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
      } else if (data.proposal || data.exchange || data.protection) {
        await refresh();
        if (data.proposal) {
          setRecheck(false);
          if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
        }
      } else {
        followRun(data.run);
      }
    } catch (error) {
      if (ticket && !ticket.current) return;
      if (error instanceof RejectedMessage) outbox.clear(sentId);
      else if (!accepted) void outbox.reconcile(sentId);
      if (!explicit && error instanceof RejectedMessage && error.code !== "in_progress") submission.current = undefined;
      if (!accepted && !manual && !partial) setInput(previous => previous || direct?.text || input);
      if (explicit && error instanceof RejectedMessage) debug.accepted();
      setMessageError(messageIssue(error, accepted, !!project.draftVersionId));
      void refresh().catch(() => setDisconnected(true));
    } finally {
      if (!ticket || ticket.current) {
        if (ticket) work.done(ticket);
        posting.current = false;
        setSending("");
        setTracking(undefined);
        setBusy(false);
      }
    }
  }

  async function restore(id: string) {
    setMenu(false);
    setRelease(undefined);
    setBusy(true);
    try {
      const data = await post(projectUrl + "/restore", { versionId: id }, "无法恢复到 V" + versionNumber(id));
      followRun(data.run);
    } catch (error) { showError(error); } finally { setBusy(false); }
  }

  async function showPublication(path: string, version: number) {
    const url = new URL(appPath(path), window.location.origin).href;
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch { /* The visitor URL remains selectable without clipboard access. */ }
    if (web) setRelease({ url, version, copied });
    else setToast(copied ? "访客链接已复制" : "发布成功，可在「分享」中复制访客链接");
  }

  async function publish(id: string, fromShare = false) {
    if (id !== versions[0]?.id && !window.confirm("将线上应用切换到此历史版本？草稿和线上记录会保留。")) return;
    setMenu(false);
    setBusy(true);
    try {
      const data = await post(projectUrl + "/publish", {
        versionId: id, expectedDeploymentId: project.deploymentId || null,
      }, "无法发布 V" + versionNumber(id));
      setProject(p => ({ ...p, deploymentId: data.deploymentId, publishedVersionId: data.versionId, deployUrl: data.url }));
      if (!fromShare) await showPublication(data.url, versionNumber(id));
    } catch (error) {
      if (fromShare) throw error;
      showError(error);
    } finally { setBusy(false); }
  }

  const results = useMemo(() => linkResults(messages, runs, versions), [messages, runs, versions]);
  const title = projectTitle(project);
  const moduleName = dataApp ? project.spec?.collections[0]?.label : undefined;
  const draftRun = runs.find(task => task.id === versions[0]?.runId);
  const webLabel = web && webLabels[web.kind] + " · " + webOrigin(draftRun);
  const failure = !preview && run && (run.status === "failed" || run.status === "cancelled")
    ? run.error || (run.status === "cancelled" ? "生成已停止。" : "生成失败，请调整需求后重试。") : undefined;
  const currentTime = (ts: number) => new Date(ts).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  const suggest = (value: string) => {
    setInput(current => current.trim() ? current.trimEnd() + "\n" + value : value);
    setMessageError(undefined);
    inputRef.current?.focus();
  };

  return (
    <div className={"ws" + (focus ? " focused" : "") + (web ? " web-workspace" : "") + (reading || taskOpen ? " reading-chat" : "") +
      (answering && !responding ? " answering" : "")}>
      <header className="ws-bar">
        <div className="ws-name">
          <Link href="/" className="logo" title="返回首页" aria-label="返回首页"><Mark size={25}/></Link>
          <button className="title-picker" onClick={() => setProjectMenu(true)} title={title}>
            <span>{title}</span><Icon name="down" size={15}/>
          </button>
          <div className="spacer"/>
          <span className="compact-live">{liveLabel}</span>
          {viewer ? <InviteControl access={props.access}/> : <Acceptance key={project.id + ":" + project.draftVersionId} projectUrl={projectUrl}
            versionId={project.draftVersionId} version={versionNumber(project.draftVersionId || "")}
            busy={locked} remaining={4000 - (input.trim() ? input.trimEnd().length + 1 : 0)}
            repairBlocked={!props.modelEnabled ? "请先配置模型，再带入修复需求。" :
              proposal || questions.length ? "请先处理待确认方案或对话中的问题。" : undefined}
            onDraft={text => {
              setFocus(false);
              if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
              suggest(text);
              requestAnimationFrame(() => inputRef.current?.focus());
            }}/>}
          <button className="history-btn" title="版本历史" aria-haspopup="dialog" onClick={() => setMenu(true)}>
            <Icon name="history" size={17}/>版本 {versions.length} ▾
          </button>
        </div>
        <div className="ws-tools">
          <div className="tool-list">
            {tools.filter(([key]) => key === "compare" ? capabilities.compare : key === "diagnose" ? capabilities.diagnostics : true)
              .map(([key, name, icon]) => <button className="tab" key={key} aria-pressed={tab === key}
              onClick={() => {
                setReading(false);
                if (window.matchMedia("(max-width: 820px)").matches) setCheckingTask(false);
                setLocation(undefined);
                if (key === "compare") compare();
                else setTab(key);
              }}>
              <Icon name={icon} size={16}/>{name}
              {key === "diagnose" && (diagnostics.length > 0 || logs.some(log => log.level === "error")) && <i className="diag-indicator" />}
            </button>)}
          </div>
          <div className="spacer"/>
          <span className="version-state">{versions.length ? "草稿 V" + versions.length + " · " + liveLabel : running ? "正在生成" : "暂无草稿"}</span>
          {project.deployUrl && <a className={"icon-btn live-link" + (liveIndex === 0 ? " live-current" : "")}
            title={"打开线上应用 · " + liveLabel} aria-label="打开线上" href={appPath(project.deployUrl)} target="_blank" rel="noreferrer">
            <Icon name="external" size={16}/>{web && liveIndex === 0 && <span>打开线上</span>}
          </a>}
          <a className="plain-btn export-btn" href={projectUrl + "/export"} title="导出当前源码 JSON" download><Icon name="download" size={16}/>导出</a>
          {!viewer && <><button className="btn share-btn" aria-label="分享" title="分享应用" aria-haspopup="dialog"
            onClick={() => setSharing(true)}><Icon name="share" size={15}/><span>分享</span></button>
          <button className="btn btn-primary publish-btn" disabled={locked || !versions.length || liveIndex === 0}
            title={web && proposal ? "待确认的修改还未应用，当前草稿为 V" + versions.length : undefined}
            onClick={() => void publish(versions[0].id)}>{liveIndex === 0 ? "已发布" : web && proposal ? "发布 V" + versions.length : "发布草稿"}</button></>}
        </div>
      </header>
      <main className="ws-body">
        <section className="panel ws-left" aria-label="历史会话">
          <div className="panel-body" ref={chatRef} hidden={taskOpen}>
            <div className="chat" aria-live="polite">
              {messages.map((line, index) => {
                if (line.journal?.debugId && line.journal.debugId === debug.job?.id && !responding &&
                    debug.job?.baseVersionId === project.draftVersionId) return null;
                if (line.journal?.state === "waiting" && sending && line.journal.id === tracking) return null;
                const result = results.get(index);
                const repair = result?.version && appliedState(result.task, line.text);
                const repairScope = repair && result?.version
                  ? `V${versions.length - result.index} · ${result.version.id === project.draftVersionId ? "当前草稿" : "历史版本"}`
                  : "";
                const runId = line.runId || result?.task.id;
                const source = web && result?.task.source && result.task.status === "ready"
                  ? webOrigin(result.task) : line.source;
                const showQuestions = line === turn && answering && !responding;
                return <div key={runId ? line.role + ":" + runId : index} data-run-id={runId}
                  data-latest-reply={line === last && line.exchangeKind ? "true" : undefined}
                  className={"msg" + (line.role === "me" ? " msg-me" : "")}>
                  {line.role === "ai" && <div className="agent-name">
                    <span className="bot"><Icon name="spark" size={16}/></span>Atoms Mini
                    {line.journal?.state === "failed" && <small className="turn-failure">未完成</small>}
                    {source && <small className={web ? "web-source" : undefined}>{source}</small>}
                    {result && <time title="任务开始时间（北京时间）">{currentTime(result.task.startedAt)} 开始</time>}
                  </div>}
                  {result && <TaskSteps web={!!web} task={result.task} events={result.task.id === run?.id ? events : undefined}/>}
                  {line.role === "me" ? <UserMessage text={line.text}/> :
                    repair ? <RepairStatus state={repair} scope={repairScope}/> :
                    !(showQuestions && questions.length === 1 && questions[0].question === line.text) &&
                      <Reply line={line}/>}
                  {result?.version && <VersionCard version={result.version} number={versions.length - result.index}
                    current={result.index === 0} live={result.index === liveIndex} history={() => setMenu(true)}
                    inspect={() => inspect(result.version!)}
                    compare={result.index > 0 && capabilities.compare ? () => compare(result.version!.id) : undefined}/>}
                  {showQuestions && <div className="project-questions" key={scope}>
                    <Questions draft={draft} locked={locked}/>
                  </div>}
                  {line.role === "me" && line.journal?.state === "failed" && !viewer &&
                    <button className="btn btn-sm" disabled={locked || !!input} onClick={() => {
                      setInput(line.text); setMode("auto"); setDiscuss(false); setReference(undefined);
                      setSkipped(scope); inputRef.current?.focus();
                    }}>重新编辑</button>}
                  {line.role === "ai" && line.journal?.state !== "waiting" && <MessageFooter text={repair ? [repair.label, repairScope, repair.detail].join("\n") : line.text} task={result?.task}
                    finishedAt={line.finishedAt} durationMs={line.durationMs} usage={line.usage}/>}
                  {line.role==="ai" && !viewer && line.usage && line.progressRef &&
                    <TurnHistory url={projectUrl} target={line.progressRef}/>}
                </div>;
              })}
              {!viewer && outbox.missing.map(row=><div key={row.id} data-unconfirmed="">
                <div className="msg msg-me"><UserMessage text={row.text}/></div>
                <div className="msg"><div className="bubble">未确认服务器收到这条消息，原文已暂存在当前标签页。不会自动重发。</div>
                  <div><button className="btn btn-sm" disabled={locked || !!input} onClick={()=>{setInput(row.text);inputRef.current?.focus();}}>取回原文</button>
                  <button className="btn btn-sm" onClick={()=>{void outbox.reconcile(row.id);void refresh().catch(showError);}}>核对状态</button>
                  <button className="btn btn-sm" onClick={()=>outbox.clear(row.id)}>移除本地记录</button></div>
                </div>
              </div>)}
              {responding && !collaborating && <div className="msg msg-me"><UserMessage text={sending}/></div>}
              {debug.issue && <div role="alert">{debug.issue} <button className="btn btn-sm" onClick={debug.sync}>同步调试</button></div>}
              {debug.job && !responding && <DebugCard key={debug.job.id} job={debug.job} version={project.draftVersionId}
                name={id => versions.some(v => v.id === id) ? "V" + versionNumber(id) : "历史草稿"}
                goalsInProposal={!!proposal?.evidence?.goals.length && proposal.debugJobId === debug.job.id}
                loaded={loadedVersion} cancel={debug.cancel} cancelling={viewer || debug.cancelling} proposal={proposal?.id}
                blocked={locked || !!proposal || !!questions.length || !!input.trim() || !!reference}
                canLocate={canLocateDiagnosis}
                locate={position => {
                  if (!canLocateDiagnosis(position)) return;
                  setLocation(previous => ({
                    scope: logScope,
                    frame: { ...position, column: position.column ?? 1 },
                    jump: (previous?.jump ?? 0) + 1,
                  }));
                  setReading(false);
                  setTab("code");
                }}
                askDisabled={locked || !!questions.length || !!input.trim() || !!reference}
                ask={() => {
                  setMode("auto");
                  setIssueId(undefined);
                  setDiscuss(false);
                  setFocus(false);
                  setInput(diagnosisQuestion);
                  if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
                  requestAnimationFrame(() => {
                    if (props.modelEnabled) inputRef.current?.focus();
                    else chatRef.current?.parentElement?.querySelector<HTMLButtonElement>(".composer-row .btn-primary")?.focus();
                  });
                }}
                replay={!props.modelEnabled ? replayDebug : undefined}
                sync={() => { debug.sync(); void refresh().catch(showError); }}
                resume={next => {
                  setIssueId(debug.job?.issueId);
                  setMode(next);
                  setDiscuss(false);
                  setInput(debug.job?.prompt ?? "");
                  setReading(window.matchMedia("(max-width: 820px)").matches);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}/>}
              {debugMismatch && <p role="status">修复方案与当前调试记录不一致，暂时不能应用。
                <button className="btn btn-sm" onClick={() => { debug.sync(); void refresh().catch(showError); }}>同步方案</button></p>}
              {proposal && !responding && <ProposalCard key={proposal.id} projectId={project.id} modelEnabled={props.modelEnabled} web={!!web} proposal={proposal} base={versions.length}
                currentVersionId={project.draftVersionId} onSync={() => void refresh().catch(showError)}
                disabled={locked || debugMismatch} waitingForAnswers={!!questions.length} recheck={recheck}
                manage={manageRules} protection={protection} onAction={action => void review(action)} onEdit={() => {
                  if (proposal.debugJobId) {
                    void review("cancel", true);
                    return;
                  }
                  if (!web) setInput(previous => previous || proposal.prompt);
                  if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
                  inputRef.current?.focus();
                  setToast(web ? "将基于待确认方案继续修改。想从当前草稿开始，请先取消方案。" : "编辑后发送，新方案会替换当前方案");
                }} />}
              {!viewer && proposal && !responding && project.draftVersionId && props.visionEnabled &&
                <VisualCompare key={"compare:"+proposal.id} url={projectUrl} versionId={project.draftVersionId}
                  proposalId={proposal.id} disabled={locked || !!debugMismatch}/>}
              {dataApp && protection?.pending && !protecting && <ProtectionCard pending={protection.pending}
                disabled={locked} hasProposal={!!proposal} change={action => void changeProtection(action)}/>}
              {release && <section className="web-release" role="status">
                <div><Icon name="check" size={16}/><strong>V{release.version} 已发布</strong>
                  <a href={release.url} target="_blank" rel="noreferrer">访问应用 <Icon name="external" size={13}/></a>
                  <button className="icon-btn" aria-label="关闭发布提示" onClick={() => setRelease(undefined)}><Icon name="close" size={14}/></button>
                </div>
                {release.copied ? <small>已复制访客链接</small> :
                  <input aria-label="访客链接" title="选择链接后复制" readOnly value={release.url}
                    onFocus={e => e.currentTarget.select()} onClick={e => e.currentTarget.select()}/>}
              </section>}
              {messageError && <Issue issue={messageError} busy={locked} dismiss={() => setMessageError(undefined)}
                sync={() => void refresh().then(() => setMessageError(undefined)).catch(showError)}/>}
              <WorkProgress work={work} rebuild={canRebuild ? report => void send(report) : undefined}/>
              {(messageError || work.partial) && failedUsage && <div className="msg" data-failed-turn="">
                <TurnUsageDetails usage={failedUsage}/>
              </div>}
              {!viewer && debug.job?.finishedAt && debug.job.usage && debug.job.baseVersionId===project.draftVersionId &&
                <TurnHistory key={"progress:"+debug.job.id} url={projectUrl} target={"debug:"+debug.job.id}/>}
              {!viewer && !busy && (running && run?.mode==="create" || debug.busy) &&
                <button className="btn btn-sm" disabled={!!input || debug.cancelling} onClick={()=>{
                  if (debug.busy && debug.job) setRevision({kind:"debug",id:debug.job.id,text:debug.job.prompt});
                  else if (run) setRevision({kind:"run",id:run.id,text:run.prompt});
                }}>补充或更正本轮要求</button>}
              {watched && <TurnProgress key={watched} url={projectUrl} target={watched} sync={() => {
                if (tracking && !sending) { setTracking(undefined); debug.sync(); void refresh().catch(showError); }
              }}/>}
              {!watched && busy && !running && !messageError && !collaborating && <RequestFeedback text={confirming ? "正在核对候选与当前草稿…" :
                repairing ? "正在分析异常并检查修复候选…" : responding && debugMode !== "auto" ?
                "正在提交调试任务…" : responding ? discussing ?
                "正在整理需要确认的问题…" : answering ? "正在整理你的回答…" : "正在处理本轮消息…" : "正在提交…"}
                detail={responding && (web || manual) ? "答疑不改变草稿，修改方案需确认后才会应用。" : undefined}/>}
              {running && <div className="msg">
                <div className="agent-name"><span className="bot"><Icon name="spark" size={16}/></span>Atoms Mini</div>
                <TaskSteps key={run.id} events={events} task={run} running web={!!web}/>
                {disconnected && <small role="status">连接中断，正在重新连接…</small>}
                {disconnected && <button className="btn btn-sm" onClick={() => void refresh().catch(showError)}>重新同步</button>}
              </div>}
            </div>
          </div>
          {props.readOnlyAgent && project.draftVersionId && <RequestCard
            key={project.draftVersionId} projectId={project.id} versionId={project.draftVersionId}
            reproduce={canReproduce ? prepareReproduction : undefined}
            version={versionNumber(project.draftVersionId)} open={taskOpen} change={setCheckingTask}/>}
          {!viewer && collaborating && !taskOpen && <WorkControls work={work} enabled={props.modelEnabled}
            reading={reading} expand={() => setReading(value => !value)}/>}
          {viewer ? <div className="invite-view">只读模式 · 验证邀请码后可修改应用</div> :
          <div className="composer" hidden={taskOpen || collaborating}>
            {!props.modelEnabled && <p className={feedbackStyles.offline} role="status">
              模型未启用。已有草稿和对话仍可查看，配置模型后刷新即可继续。
            </p>}
            {answering && !responding ? <div className="discussion-actions project-answers">
              <AnswerActions draft={draft} locked={locked}/>
              <button type="button" className="plain-btn" disabled={locked} onClick={() => setSkipped(scope)}>暂不回答</button>
            </div> : dataApp && props.modelEnabled && !responding && !reference && <div className="suggestions">
                <button className="chip" disabled={locked} onClick={() => suggest("这个应用有哪些字段？")}>查看字段</button>
                {moduleName && <button className="chip" disabled={locked} onClick={() => suggest("给" + moduleName + "加一个来源字段")}>添加字段</button>}
                <button className="chip" disabled={locked} onClick={() => suggest("把主题色换成绿色")}>修改主题色</button>
            </div>}
            <div className="chat-box" {...uploads.handlers(locked || debugMode !== "auto")}>
              {(debugMode === "auto" || uploads.payload) && <ChatFiles files={uploads} disabled={locked}
                preview={project.draftVersionId && !reference && !proposal ? { url: projectUrl + "/visual", versionId: project.draftVersionId } : undefined}/>}
              {debugMode !== "auto" && uploads.payload && <small>请切回自动处理后发送附件。</small>}
              {reference && <small className="discussion-mode" role="status" data-message-reference={reference.kind}>
                {referenceChanged ? "引用对象或对话状态已变化。请移除后重新选择。" :
                  reference.kind === "history" ? "只读引用历史版本 V" + reference.number + "，不修改草稿。" :
                    reference.attachment.scope + (visualContext?.adoption === "all" ? " · 采纳全部建议" : " · 仅作参考")}
                {" "}<button className="plain-btn" disabled={locked} onClick={() => setReference(undefined)}>移除引用</button>
              </small>}
              {discussing && <small role="status" className="discussion-mode">
                先讨论，草稿保持不变。只想听建议时，可以说“仅分析”。
              </small>}
              {debugMode !== "auto" && <small role="status">{proposal ? "请先应用或取消现有方案。" :
                debugMode === "reproduce" ? "仅复现当前草稿，不生成修改。请核对输入，点击「发送」后才会开始。" :
                  "结合源码与运行证据排查。自动检查覆盖不到的部分可试用后确认。"}</small>}
              <textarea ref={inputRef} disabled={!props.modelEnabled && !askingDiagnosis}
                readOnly={!props.modelEnabled || responding && manual} value={input} onChange={e => setInput(e.target.value)}
                placeholder={!props.modelEnabled ? "配置 AI 模型后可继续修改" : answering ? "逐题选择或补充想法，点击发送一起提交…" :
                  reference?.kind === "history" ? "询问所选历史版本…" : visualContext ? "描述希望怎样调整所选区域…" :
                  discussing ? "先讨论要改的内容，确认方案后再应用…" : proposal?.debugJobId ? "可以询问原因。如需修改请先取消当前方案…" :
                  web && proposal ? "补充待确认方案的修改要求…" : "描述你的想法、看到的问题，或询问当前功能…"} aria-label="项目对话"
                onKeyDown={e => {
                  if (!manual && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }} />
              {draft.message.length > 3500 && <small role="status" className={draft.message.length > 4000 ? "reply-limit" : undefined}>
                {draft.message.length} / 4000{draft.message.length > 4000 && " · 请缩短后发送，原文已保留"}</small>}
              <div className="composer-row">
                {!props.modelEnabled || !project.spec ? <span>{props.modelEnabled ? "AI 对话" : "未配置模型，暂时无法生成"}</span> :
                  answering ? <span>点击发送，一起提交</span> : questions.length ?
                    <button className="plain-btn" disabled={locked} onClick={() => setSkipped(undefined)}>继续回答</button> :
                    <button className="plain-btn discuss-toggle" aria-pressed={discussing} disabled={locked || !!reference}
                      title={discussing ? "切回自动处理" : "先讨论需求。仅分析时不会生成修改。"}
                      onClick={() => { setMode("auto"); setIssueId(undefined); setDiscuss(!discussing); inputRef.current?.focus(); }}>
                      <Icon name={discussing ? "check" : "plan"} size={14}/>先讨论
                    </button>}
                {project.draftVersionId && props.modelEnabled && !questions.length && !discussing && !proposal &&
                  <DebugMode mode={debugMode} disabled={locked || !!reference} change={value => {
                    setMode(value);
                    setIssueId(undefined);
                    setDiscuss(value === "auto" ? undefined : false);
                    inputRef.current?.focus();
                  }}/>}
                {project.draftVersionId && !questions.length && <button type="button" className="plain-btn visual-toggle"
                  disabled={locked || reference?.kind === "history"} aria-label="视觉检查" aria-haspopup="dialog" title="点选或框选草稿首屏，上传参考截图"
                  onClick={() => setVisual(project.draftVersionId)}><Icon name="select" size={16}/><b>视觉检查</b></button>}
                {(web || answering || reading || proposal || debug.job) && <button className="plain-btn chat-expand" aria-expanded={reading}
                  onClick={() => setReading(value => !value)} aria-label={reading ? "收起对话" : "展开对话"}>
                  <Icon name={reading ? "down" : "up"} size={14}/>{reading ? "收起" : "对话"}
                </button>}
                {dataApp && <button className={"plain-btn guard-button" + (protection?.rules.length ? " active" : "")}
                  aria-label="需求保护" title="需求保护" aria-haspopup="dialog" onClick={manageRules}>
                  <Icon name="shield" size={16}/><b>需求保护</b>{!!protection?.rules.length && <em>{protection.rules.length}</em>}
                </button>}
                {running ? <button className="btn btn-sm" onClick={() => void post(appPath("/api/runs/" + run.id + "/cancel"), {}).catch(showError)}>停止</button>
                  : <button className="btn btn-primary btn-sm" onClick={() => void send()} disabled={!canSend}>{manual ? "发送" : "发送 ⏎"}</button>}
              </div>
            </div>
          </div>}
        </section>
        <section className="panel work-pane" aria-label="应用工作区">
          <div className="work-actions">
            {!viewer && project.draftVersionId && <button className="plain-btn" disabled={locked}
              onClick={()=>setMemoryOpen(true)}>项目约定</button>}
            <button className="plain-btn" onClick={() => setActivity(true)} title="查看最近一次运行">
              <Icon name="pulse" size={15}/>活动
            </button>
            <button className="plain-btn" onClick={() => { setReading(false); setFocus(!focus); }}>{focus ? "退出放大" : "放大 ↗"}</button>
          </div>
          <div className="preview-slot" hidden={tab !== "preview"}>
            <PreviewPane key={project.draftVersionId + ":" + reload} url={preview} webLabel={webLabel} onLoaded={setLoadedVersion}
              sync={refresh}
              picker={canPick && tab === "preview" && project.draftVersionId ? {
                versionId: project.draftVersionId, projectUrl, start: pickLive, consume: () => setPickLive(false),
                attach: attachment => {
                  setFocus(false);
                  setIssueId(undefined);
                  setMessageError(undefined);
                  setReference({ kind: "visual", attachment });
                  if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
                  inputRef.current?.focus();
                },
              } : undefined}
              insights={!viewer && project.draftVersionId && tab === "preview" ? {
                url: projectUrl, version: project.draftVersionId, number: versionNumber(project.draftVersionId),
                enabled: capabilities.diagnostics, blocked: !props.modelEnabled || locked || !!proposal || !!questions.length || discussing,
                remaining: 4000 - (input.trim() ? input.trimEnd().length + 1 : 0),
                locate: (file, line) => {
                  if (!Object.hasOwn(files, file) || !Number.isSafeInteger(line) || line < 1) return;
                  setLocation({ scope: logScope, frame: { file, line, column: 1 } });
                  setTab("code");
                },
                insert: text => {
                  setFocus(false);
                  if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
                  suggest(text);
                  requestAnimationFrame(() => inputRef.current?.focus());
                },
              } : undefined}
              progress={running ? STATUS[run.status] : undefined} failure={failure}
              retry={() => { setFocus(false); suggest(run?.prompt || project.prompt); }}
              report={capabilities.diagnostics ? report : undefined}
              onLog={logScope ? addLog : undefined}
              onDiagnose={capabilities.diagnostics ? () => setTab("diagnose") : undefined}/>
          </div>
          {tab === "code" && <CodePane key={location?.jump} files={files}
            location={location?.scope === logScope ? location?.frame : undefined} />}
          {capabilities.compare && tab === "compare" && <ComparePanel key={(from || "") + versions.length} url={projectUrl} versions={versions}
            initialFrom={from} live={project.publishedVersionId} />}
          {capabilities.diagnostics && tab === "diagnose" && <DiagnosticPanel items={diagnostics} versions={versions} url={projectUrl}
            logs={logs} files={files} onClearLogs={clearLogs}
            repair={{ blocked: repairBlocked, busy: locked, submit: requestRepair }}
            onLocate={frame => { setLocation({ scope: logScope, frame }); setTab("code"); }}
            modelEnabled={props.modelEnabled} onCompare={capabilities.compare ? () => compare() : undefined}
            onCite={id => {
              void post(projectUrl + "/diagnostics", { action: "cite", diagnosticId: id })
                .then(refresh).then(() => { setFocus(false); inputRef.current?.focus(); }).catch(showError);
            }}
            onReload={() => { setReload(n => n + 1); setTab("preview"); void refresh().catch(showError); }} />}
        </section>
      </main>
      {visual && visual === project.draftVersionId && <VisualCheck key={visual} projectUrl={projectUrl}
        pickLive={canPick ? extra => {
          if (extra.trim()) setInput([input, extra].filter(Boolean).join("\n"));
          setVisual(undefined);
          setTab("preview");
          setReading(false);
          setPickLive(true);
        } : undefined}
        versionId={visual} version={versionNumber(visual)} original={input}
        disabled={!props.modelEnabled ? "开发模型未配置。可以查看和复制检查结果。" :
          locked ? "请等待当前任务结束。" : proposal || questions.length ? "请先处理待确认方案或问题。" :
            manual ? "当前模式仅供查看。如需引用，请先切回自动处理。" : undefined}
        modify={uploads.payload ? undefined : (text,attachment)=>{
          setVisual(undefined);
          setReference({kind:"visual",attachment});
          if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
          void send(undefined,{text,attachment});
        }}
        close={() => setVisual(undefined)} insert={(text, attachment) => {
          setVisual(undefined);
          setFocus(false);
          setMode("auto");
          setIssueId(undefined);
          setMessageError(undefined);
          if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
          setReference({ kind: "visual", attachment });
          if (text.trim()) setInput(current => current.trim() ? current + "\n" + text : text);
          requestAnimationFrame(() => inputRef.current?.focus());
        }}/>}
      {past && <HistoryPreview web={!!web} version={past.version} projectUrl={projectUrl} number={past.number}
        cite={props.modelEnabled && !locked && !proposal && !manual && !questions.length && !visualContext ? () => {
          setReference({ kind: "history", ref: past.version.id, number: past.number });
          setPast(undefined);
          setCheckingTask(false);
          setFocus(false);
          if (window.matchMedia("(max-width: 820px)").matches) setReading(true);
          requestAnimationFrame(() => inputRef.current?.focus());
        } : undefined}
        close={() => setPast(undefined)} history={() => { setPast(undefined); setMenu(true); }}/>}
      {dataApp && protecting && <ProtectionDrawer protection={protection} close={() => setProtecting(false)} hasProposal={!!proposal}
        disabled={locked} error={ruleError} reload={() => void readProtection()} hasDraft={!!project.draftVersionId}
        change={action => void changeProtection(action)}/>}
      {sharing && <ShareDialog project={project} draft={versions.length} live={liveIndex < 0 ? 0 : versions.length - liveIndex}
        locked={locked} close={() => setSharing(false)} publish={() => publish(versions[0].id, true)} refresh={refresh}/>}
      {menu && <StudioDialog title="版本历史" close={() => setMenu(false)} side>
        <div className="version-menu">
          <p className="muted">恢复只更新草稿，发布才会改变线上页面。{web ? "重新加载会重置预览中的操作。" : "业务数据保留。"}</p>
          {!versions.length && <p>生成完成后，版本将出现在这里。</p>}
          {versions.map((v, i) => <article key={v.id} className={"version-item" + (i === 0 ? " current" : "")}>
            <div className="version-meta"><b>V{versions.length - i}</b>{i === 0 && <span>草稿</span>}{liveIndex === i && <span>线上</span>}<time>{currentTime(v.createdAt)}</time></div>
            <p>{v.label}</p>
            <div className="chips"><small>{v.fileCount} 个文件</small><div className="spacer"/>
              {i > 0 && <button className="btn btn-sm" onClick={() => inspect(v)}>只读预览</button>}
              {i > 0 && capabilities.compare && <button className="btn btn-sm" onClick={() => compare(v.id)}>对比</button>}
              {!viewer && i > 0 && <button className="btn btn-sm" disabled={locked} onClick={() => void restore(v.id)}>恢复草稿</button>}
              {!viewer && liveIndex !== i && <button className="btn btn-sm" disabled={locked} onClick={() => void publish(v.id)}>发布</button>}
            </div>
          </article>)}
          {project.deployUrl && <div className="chips">
            <a className="btn" href={appPath(project.deployUrl)} target="_blank" rel="noreferrer">打开线上 ↗</a>
            <CopyLink path={appPath(project.deployUrl)} label="复制访客链接"/>
          </div>}
          <a className="plain-btn" href={projectUrl + "/export"} download>导出当前源码 JSON <Icon name="download" size={15}/></a>
          {toast && <div role="status">{toast}</div>}
        </div>
      </StudioDialog>}
      {projectMenu && <StudioDialog title="项目导航" close={() => setProjectMenu(false)} side>
        <div className="project-menu">
          <Link href="/"><Icon name="home"/>首页</Link>
          <Link href="/resources"><Icon name="compass"/>资源库</Link>
          <Link href="/projects"><Icon name="folder"/>我的项目</Link>
          <small>当前项目</small><strong>{title}</strong>
          {otherProjects.length > 0 && <small>切换项目</small>}
          {otherProjects.slice(0,10).map(p => <Link key={p.id} href={"/w/" + p.slug} prefetch={false}>
            <Icon name="layers"/>{projectTitle(p)}</Link>)}
        </div>
      </StudioDialog>}
      {revision && <StudioDialog title="补充或更正" close={()=>setRevision(undefined)}>
        <div className="project-memory">
          <p>编辑时原任务继续运行。取回后将停止旧任务，保留已有记录，核对后再发送。</p>
          <textarea rows={8} aria-label="修订后的完整要求" value={revision.text} maxLength={4000}
            onChange={e=>setRevision({...revision,text:e.target.value})}/>
          <button className="btn btn-primary" disabled={busy || !revision.text.trim() || revision.text.length>4000 ||
            (revision.kind==="debug" ? !debug.busy || debug.job?.id!==revision.id : !running || run?.id!==revision.id)}
            onClick={()=>void takeBack()}>停止旧任务并取回输入框</button>
          <button className="btn" disabled={busy} onClick={()=>{setInput(revision.text);setRevision(undefined);}}>仅填入输入框</button>
        </div>
      </StudioDialog>}
      {memoryOpen && <StudioDialog title="项目约定" close={()=>setMemoryOpen(false)} side>
        <ProjectMemory url={projectUrl} close={()=>setMemoryOpen(false)}/>
      </StudioDialog>}
      {activity && <StudioDialog title="运行活动" close={() => setActivity(false)} side>
        <div className="task-panel">
          {!viewer && project.draftVersionId && <RuntimeService key={project.draftVersionId} projectUrl={projectUrl}
            versionId={project.draftVersionId} version={versionNumber(project.draftVersionId)} disabled={locked}
            reload={() => { setReading(false); setTab("preview"); setReload(n => n + 1); }}/>}
          <small>最近一次任务</small>
          <div className="chips"><span>{Object.keys(files).length} 个文件</span><span>{versions.length} 个版本</span></div>
          {run && <><strong>{run.prompt}</strong><TaskSteps web={!!web} key={"activity-"+run.id} task={run} events={events} running={running} expanded/></>}
        </div>
      </StudioDialog>}
      {blocked && <StudioDialog title="需求保护已拦截操作" close={() => { setBlocked(undefined); setToast(""); }}>
        <div className="blocked-action" role="alert">
          <strong>{blocked.reason}</strong>
          <ConflictList conflicts={blocked.conflicts}/>
          <p>草稿和线上版本保持不变。如需解除保护，请在规则列表中单独确认。</p>
          <div className="chips">
            <button className="btn" onClick={() => { setBlocked(undefined); setToast(""); }}>关闭提示</button>
            <button className="btn btn-primary" onClick={manageRules}>管理保护规则</button>
          </div>
        </div>
      </StudioDialog>}
      {toast && !menu && !blocked && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
