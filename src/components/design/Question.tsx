import { useEffect, useState } from "react";
import type { DesignQuestion } from "@/lib/design/types";
import { Icon } from "../StudioIcons";

type Answer = { choice?: number | "custom"; text?: string };

function answerText(question: DesignQuestion, answer?: Answer) {
  if (answer?.choice === "custom") return answer.text?.trim() || "";
  return answer?.choice === undefined ? "" : question.options[answer.choice] || "";
}

// A revision or project exchange owns one set of answers. Selection never performs I/O.
export function useAnswers(scope: string, questions: DesignQuestion[], reply: string) {
  const [draft, setDraft] = useState<{ scope: string; answers: Record<number, Answer>; delegate: boolean }>();
  const answers: Record<number, Answer> = draft?.scope === scope ? draft.answers : {};
  const delegate = draft?.scope === scope && draft.delegate;
  useEffect(() => { setDraft(undefined); }, [scope]);

  const lines = questions.flatMap((question, i) => {
    const value = answerText(question, answers[i]);
    if (!value) return [];
    // Single choices are matched verbatim by the module selector and the plan API.
    if (questions.length === 1 && !reply.trim() && typeof answers[i]?.choice === "number") return [value];
    return [`${i + 1}. ${question.question}\n${value}`];
  });
  const remaining = questions.length - lines.length;
  const decision = delegate && remaining ? (lines.length ? "其余未答的问题请你帮我决定。" : "你帮我决定") : "";
  const message = [...lines, decision, reply.trim()].filter(Boolean).join("\n");

  function change(index: number, value: Answer) {
    const next = { ...answers, [index]: value };
    setDraft({ scope, answers: next, delegate: delegate && questions.some((q, i) => !answerText(q, next[i])) });
  }

  return {
    questions, answers, change, delegate, remaining, message,
    toggle: () => setDraft({ scope, answers, delegate: !delegate }),
    clear: () => setDraft(undefined),
  };
}

type AnswerProps = { draft: ReturnType<typeof useAnswers>; locked: boolean };

export function Questions({ draft, locked }: AnswerProps) {
  return draft.questions.map((q, i) =>
    <Question key={q.id} locked={locked} question={q} number={i + 1}
      answer={draft.answers[i]} change={value => draft.change(i, value)}/>);
}

export function AnswerActions({ draft, locked }: AnswerProps) {
  const total = draft.questions.length;
  if (!total) return null;
  const answered = total - draft.remaining;
  return <>
    <span className="answer-progress" role="status">已答 {answered}/{total} 题</span>
    {!!draft.remaining && <button type="button" className="chip" aria-pressed={draft.delegate}
      onClick={draft.toggle} disabled={locked}>
      <Icon name={draft.delegate ? "check" : "spark"} size={14}/>{answered ? "其余请 AI 决定" : "你帮我决定"}
    </button>}
  </>;
}

function Question({ question, number, locked, answer = {}, change }: {
  question: DesignQuestion; number: number; locked: boolean; answer?: Answer; change: (answer: Answer) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { options, recommended } = question;
  const { choice, text } = answer;
  function toggle(value: number | "custom") {
    change({ ...answer, choice: choice === value ? undefined : value });
  }

  return <div className="design-question" role="group" aria-label={question.question}>
    <strong><span aria-hidden="true">{number}</span>{question.question}</strong>
    <div>
      {options.map((option, i) => (expanded || i < 3 || choice === i) &&
        <button type="button" key={i} disabled={locked} className="design-option" aria-label={option}
          aria-pressed={choice === i} onClick={() => toggle(i)}>
          <span>{option}</span>{recommended === option && <small>推荐</small>}
          {choice === i && <Icon name="check" size={15}/>}
        </button>)}
      {options.length > 3 && <button type="button" className="plain-btn" disabled={locked}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起选项" : "更多选项"}<Icon name={expanded ? "up" : "down"} size={14}/>
      </button>}
      <button type="button" className="design-option custom-option" disabled={locked}
        aria-pressed={choice === "custom"} onClick={() => toggle("custom")}>
        <Icon name="plan" size={14}/>自己填写
      </button>
    </div>
    {choice === "custom" && <textarea autoFocus rows={2} maxLength={4000} disabled={locked}
      aria-label={`第 ${number} 题的回答`} placeholder="写下你对这道题的想法…" value={text ?? ""}
      onChange={event => change({ ...answer, text: event.target.value })}/>}
  </div>;
}
