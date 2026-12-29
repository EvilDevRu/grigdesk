import type { WebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import type { ChatHead, ChatMessage, ChatMeta, StoredChat } from '../historyStore.ts';
import type { historyRange } from '../historyWindow.ts';
import type {
  AppendReceipt, AssistantBlock, ChatSeed, TurnFinal, UsageSnapshot, UserMessage,
} from '../historyWriter.ts';
import type { ReceiptChanges, ReceiptPage, receiptPage } from './receipts.ts';
import type { InTurnRecord } from '../inTurnLedger.ts';
import type { TurnEntry } from '../turnLedger.ts';
import type { AdmissionState, QuestionOwner } from './admissions.ts';
import type { Normalization } from './settings.ts';
import type { Match } from './search.ts';
import type { BlockLookup, BlockQuery, BlockSlice, artifactOutcome, publishedBlock } from './lookups.ts';
import type { CatalogProgress, CatalogRequest } from './catalog.ts';
import type { Scope, RecipientCursor, Recipient } from './heads.ts';
import type { ChatStep } from '../streamSteps.ts';
import type { RecordSnapshot } from './repository.ts';
import type { BlockBoundary, StepBatch, StepBoundary } from './steps.ts';

// Команды — внутренняя граница истории. За пределы процесса не выходит
// ни SQL, ни имя файла подключения, ни дескриптор транзакции.
export interface StorageStats {
  reads: {
    messages: number;
    steps: number;
    bytes: number;
  };
  cleanupPending: boolean;
  commits: number;
  workerHeap: number;
  wal: boolean;
  fts: boolean;
}

export interface MigrationReport {
  files: number;
  imported: number;
  reused: number;
  messages: number;
  bytes: number;
  available: number;
  required: number;
  errors: Array<{ file: string; code: string }>;
  state: string;
}

export interface UsagePacket {
  writer: string;
  token: string;
  tape: number;
  delta: UsageSnapshot;
}

export type Mutation =
  | { type: 'create'; seed: ChatSeed }
  | {
    type: 'user';
    message: UserMessage;
    generation?: string;
  }
  | {
    type: 'block';
    block: AssistantBlock;
    span?: BlockBoundary;
  }
  | {
    type: 'steps';
    runId: string;
    steps: ChatStep[];
  }
  | {
    type: 'final';
    final: TurnFinal;
    span?: StepBoundary;
  }
  | { type: 'usage'; packet: UsagePacket }
  | {
    type: 'recover';
    turnId: string;
    runId: string;
    generation?: string;
    rows: ChatMessage[];
  }
  | {
    type: 'replace';
    base: string;
    chat: StoredChat;
  }
  | {
    type: 'edit';
    base: string;
    patch: Partial<StoredChat>;
    keepOrder?: boolean;
    preserveDate?: boolean;
    clear?: boolean;
    note?: ChatMessage;
    force?: boolean;
  };

export interface WriteRequest {
  id: string;
  now: number;
  surface: string;
  change: Mutation;
}

export interface WriteResult {
  receipt: AppendReceipt;
  head?: WebChatHead;
}

export interface PageRequest {
  id: string;
  before?: string;
  limit?: number;
  web?: boolean;
}

export interface HistoryPage {
  chat: StoredChat;
  version: string;
  window?: ReturnType<typeof historyRange>;
  receiptIndices?: number[];
  spool?: { file: string; size: number };
}

export interface HistoryCommands {
  syncReceipts: [ReceiptChanges, void];
  receiptPage: [ReceiptPage, ReturnType<typeof receiptPage>];
  storedReceipt: [InTurnRecord, boolean];
  admission: [TurnEntry, AdmissionState];
  owner: [string, QuestionOwner | null];
  blocks: [BlockQuery, BlockSlice];
  block: [BlockLookup, ReturnType<typeof publishedBlock>];
  artifactOutcome: [{ id: string; runId: string }, ReturnType<typeof artifactOutcome>];
  evidence: [{ id: string; turnId: string }, StoredChat | null];
  stopped: [string, string];
  snapshot: [string, RecordSnapshot | null];
  page: [PageRequest, HistoryPage | null];
  write: [WriteRequest, WriteResult];
  events: [{
    id: string;
    generation: string;
    batch: StepBatch;
  }, void];
  remove: [{ id: string; at: number }, boolean];
  deleted: [string, boolean];
  meta: [undefined, ChatMeta];
  saveMeta: [ChatMeta, void];
  normalize: [Normalization, { changed: boolean; next: string }];
  head: [string, ChatHead | null];
  heads: [undefined, ChatHead[]];
  recipients: [RecipientCursor | undefined, Recipient[]];
  ids: [undefined, Set<string>];
  recovery: [undefined, string[]];
  worktrees: [string[], Map<string, number>];
  scope: [Scope, ChatHead[]];
  catalog: [CatalogRequest, CatalogProgress];
  forgetCatalog: [string, void];
  search: [{ query: string; archived: boolean }, Match[]];
  webHeads: [undefined, WebChatHead[]];
  stats: [undefined, StorageStats];
  checkpoint: [undefined, void];
  report: [undefined, MigrationReport | null];
  verify: [undefined, { chats: number; messages: number }];
  close: [undefined, void];
}

export type HistoryOperation = keyof HistoryCommands;

export type Request = {
  [K in HistoryOperation]: {
    op: K;
    input: HistoryCommands[K][0];
    id: number;
  }
}[HistoryOperation];

export interface Failure {
  code: string;
  statusCode: number;
  message: string;
  conflicts?: unknown[];
}

export interface Response {
  id: number;
  result?: unknown;
  failure?: Failure;
}

export interface HistoryPort {
  call<K extends HistoryOperation>(
    name: K, input: HistoryCommands[K][0],
  ): Promise<HistoryCommands[K][1]>;
  close(): Promise<void>;
}

export const OPERATIONS = ['dry-run', 'migrate', 'verify', 'backup', 'export'] as const;

export interface Maintenance {
  op: typeof OPERATIONS[number];
  root: string;
  out?: string;
}
