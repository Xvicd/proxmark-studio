export type AppSettings = {
  client_path: string;
  port: string;
  baud: number | null;
  extra_args: string;
  use_mock: boolean;
  language: "ru" | "en";
  theme: "dark" | "light";
  command_timeout_secs: number;
  incognito: boolean;
  wait_for_port: boolean;
  auto_refresh_catalog: boolean;
  expert_mode: boolean;
};

export type PortInfo = {
  name: string;
  description: string;
  vid?: number | null;
  pid?: number | null;
  serial_number?: string | null;
  manufacturer?: string | null;
  product?: string | null;
};

export type CommandNode = {
  path: string;
  name: string;
  category: string;
  description: string;
  offline: boolean;
  is_group: boolean;
  help?: string | null;
};

export type CatalogResult = {
  commands: CommandNode[];
  source: string;
  generated_at: string;
  client_path: string;
};

export type Operation = {
  id: number;
  kind: string;
  command: string;
  status: string;
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
  result?: string | null;
  error?: string | null;
};

export type DumpFile = {
  name: string;
  path: string;
  size: number;
  modified: string;
  extension: string;
};

export type DumpContent = {
  path: string;
  name: string;
  size: number;
  data_b64: string;
};

export type DumpCompareInfo = {
  name: string;
  path: string;
  size: number;
};

export type DumpDiffBlock = {
  block: number;
  offset: number;
  before: string;
  after: string;
  changed: number[];
};

export type DumpComparison = {
  left: DumpCompareInfo;
  right: DumpCompareInfo;
  block_size: number;
  total_blocks: number;
  changed_blocks: number;
  changed_bytes: number;
  only_left_blocks: number;
  only_right_blocks: number;
  identical: boolean;
  blocks: DumpDiffBlock[];
  truncated: boolean;
};

export type DumpCardInfo = {
  uid: string;
  sak: string;
  atqa: string;
  kind: string;
  size: number;
  block_size: number;
  keys: number;
};

export type Card = {
  id: number;
  name: string;
  uid: string;
  kind: string;
  notes: string;
  dump_path?: string | null;
  created_at: string;
  updated_at: string;
};

export type DictionaryInfo = {
  id: number;
  name: string;
  source: string;
  path: string;
  key_count: number;
  created_at: string;
};

export type DictionaryContent = {
  info: DictionaryInfo;
  keys: string[];
  total: number;
};

export type RemoteDictionary = {
  name: string;
  size: number;
  download_url: string;
  source: string;
};

export type SessionState = {
  status: string;
  message: string;
  port: string;
  client_path: string;
  mock: boolean;
  started_at: string;
};

export type AppInfo = {
  version: string;
  data_dir: string;
  dumps_dir: string;
  catalog_source: string;
  catalog_count: number;
  client_path: string;
  client_found: boolean;
  mock_path?: string | null;
  platform: string;
};

export type Pm3Event =
  | { type: "output"; stream: string; line: string }
  | {
      type: "state";
      status: string;
      message: string;
      port: string;
      client_path: string;
      mock: boolean;
    }
  | { type: "job_started"; id: number; command: string }
  | { type: "job_finished"; id: number; success: boolean; message: string }
  | { type: "job_timeout"; id: number; command: string }
  | { type: "error"; message: string };

export type ConsoleLine = {
  id: number;
  stream: string;
  text: string;
  time: string;
};

export type JobStatus = "running" | "success" | "error" | "timeout";

export type DiagnosticTone = "ok" | "warn" | "bad" | "info";

export type DiagnosticRow = {
  label: string;
  value: string;
  tone?: DiagnosticTone;
};

export type DiagnosticCard = {
  id: string;
  kind: "tune" | "hf" | "lf";
  title: string;
  command: string;
  tone: DiagnosticTone;
  rows: DiagnosticRow[];
  tags: string[];
  notes: string[];
};

export type Job = {
  id: number;
  command: string;
  status: JobStatus;
  startedAt: number;
  message?: string;
};

export type Page =
  | "device"
  | "console"
  | "commands"
  | "library"
  | "cards"
  | "dictionaries"
  | "recipes"
  | "write"
  | "tools"
  | "updates"
  | "operations"
  | "settings";

export type RecipeParam = {
  name: string;
  label?: string;
  default?: string;
  required?: boolean;
  hint?: string;
};

export type RecipeStep =
  | {
      kind: "command";
      command: string;
      timeout_secs?: number | null;
      continue_on_error?: boolean;
      label?: string;
    }
  | { kind: "pause"; delay_ms: number; label?: string }
  | { kind: "prompt"; message: string };

export type RecipeBody = {
  params: RecipeParam[];
  steps: RecipeStep[];
};

export type Recipe = {
  id: string;
  name: string;
  description: string;
  category: string;
  builtin: boolean;
  body: RecipeBody;
  updated_at?: string;
};

export type RecipeEvent =
  | {
      type: "step";
      run_id: number;
      index: number;
      total: number;
      status: string;
      label?: string;
      command?: string;
      message?: string;
    }
  | {
      type: "finished";
      run_id: number;
      status: string;
      completed: number;
      total: number;
      message: string;
    };

export type ToastKind = "success" | "error" | "info";
