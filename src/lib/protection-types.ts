import type { FieldType } from "./types";

export type Rule = {
  id: string;
  collection: string;
  field?: string;
  kind: "exists" | "required" | "type";
  fieldType?: FieldType;
  label: string;
};

export type Conflict = { ruleId: string; message: string };

export type Protection = {
  revision: number;
  rules: Rule[];
  pending: { id: string; prompt: string; rules: Rule[]; baseVersionId: string; revision: number } | null;
};
