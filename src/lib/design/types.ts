export type DesignBrief = {
  kind: "game" | "site" | "tool" | "data" | "general";
  title: string;
  goal: string;
  audience: string;
  features: string[];
  design: string;
  constraints: string[];
  assumptions: string[];
  outOfScope: string[];
  acceptanceCriteria: string[];
  openQuestions: string[];
};

export type DesignQuestion = { id: string; question: string; options: string[]; recommended?: string };
export type DesignMessage = { id: string; role: "user" | "assistant"; text: string; ts: number };
export type DesignResult = {
  resetContext?: boolean;
  brief: DesignBrief;
  questions: DesignQuestion[];
  reply: string;
  source: "llm" | "rules";
  model?: string;
  ready: boolean;
  buildPrompt: string;
};
export type DesignSession = {
  id: string;
  revision: number;
  status: "clarifying" | "pending_confirmation" | "cancelled" | "handed_off";
  brief: DesignBrief;
  questions: DesignQuestion[];
  messages: DesignMessage[];
  source: "llm" | "rules";
  model?: string;
  needsRevision?: boolean;
  pendingMessage?: string;
  createdAt: number;
  updatedAt: number;
  project?: { id: string; slug: string };
  runId?: string;
};
export type DesignInput = {
  history?: import("./consistency").DiscussionTurn[];
  prompt: string;
  previous?: DesignSession;
  plan: boolean;
  model: boolean;
  beforeCall?: () => void;
};
