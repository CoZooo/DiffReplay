export type StepKind = "user" | "assistant" | "tool" | "subagent" | "context";
export type StepStatus = "running" | "completed" | "failed" | "canceled" | "interrupted" | "unknown";

export interface StepRecord {
  key: string;
  parentKey?: string;
  phase: "start" | "finish" | "point" | "import";
  kind: StepKind;
  name: string;
  status: StepStatus;
  command?: string;
  args?: unknown;
  result?: unknown;
  text?: string;
  paths?: string[];
  artifacts?: string[];
  started?: number;
  ended?: number;
  exitCode?: number;
  capture?: boolean;
}

export interface Step {
  id: string;
  turnId: string;
  turn: string;
  agent: string;
  session: string;
  backend: string;
  platform: string;
  key: string;
  parentKey: string | null;
  name: string;
  kind: StepKind;
  status: StepStatus;
  started: number | null;
  ended: number | null;
  duration: number | null;
  before: string | null;
  after: string | null;
  count: number;
  additions: number;
  deletions: number;
  stagedCount: number;
  command: string | null;
  summary: string;
  exitCode: number | null;
  artifacts: string[];
  truncated: boolean;
  redacted: boolean;
}
export type StepDetail = Step & { args: unknown; result: unknown; text: string | null };
export type StepPage = { steps: Step[]; total: number; warnings: string[] };
