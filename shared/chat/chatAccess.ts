export interface ExecutorChatAccess {
  imageInput: boolean;
  webSearch: boolean;
  goalRoundLimit: number;
  projectMcpNames: string[];
  writeAdditionalFolders?: boolean;
  directSsh?: boolean;
  directDb?: boolean;
  workflow?: boolean;
  schedule?: boolean;
}

export interface ChatAccess extends ExecutorChatAccess {
  writablePath: string;
  readOnlyPaths: string[];
  additionalWritablePaths?: string[];
  browser: 'unavailable' | 'ready';
  browserReason?: 'owner' | 'mode';
  browserTabs: number;
  browserTabTitles: string[];
}
