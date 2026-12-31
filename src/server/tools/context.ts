import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  PaperLayout,
  PaperRecord,
  ParseJobStatus,
} from '../../shared/types.js';
import type { CliInstallManager } from '../ai-engine.js';
import type { ConfigStore } from '../config.js';
import type { PaperChatStore } from '../paper-chat.js';
import type { SkillJobManager } from '../skill-runner.js';
import type { SkillStore } from '../skill-store.js';
import type { VaultEngine } from '../vault.js';

export const APP_ONLY = { ui: { visibility: ['app'] } };

export function okResult(text: string, structured?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

export function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

export interface PaperReadToolContext {
  server: McpServer;
  appUri: string;
  vault: VaultEngine;
  configStore: ConfigStore;
  skillStore: SkillStore;
  paperChatStore: PaperChatStore;
  skillJobs: SkillJobManager;
  cliInstaller: CliInstallManager;
  ensureScanned: (opts?: { allowStaleBackground?: boolean }) => Promise<void>;
  enrichPaperWithEasyScholar: (
    paper: PaperRecord,
    forceRefresh?: boolean
  ) => Promise<PaperRecord>;
  translateAndPersistPaperTitle: (
    paperId: string,
    force?: boolean
  ) => Promise<{ paper: PaperRecord; translated: boolean; providerUsed?: string }>;
  autoTagAndPersistPaper: (
    paperId: string,
    force?: boolean
  ) => Promise<{ paper: PaperRecord; tags: string[]; updated: boolean; source: string }>;
  startParseJob: (
    paperId: string,
    force?: boolean
  ) => Promise<{ jobStatus: ParseJobStatus; cachedLayout?: PaperLayout | null }>;
  pollParseJobOnce: (
    paperId: string
  ) => Promise<{ jobStatus: ParseJobStatus; layout?: PaperLayout | null }>;
  purgePaperRuntimeState: (paperId: string) => void;
  migratePaperRuntimeState: (oldPaperId: string, newPaperId: string) => void;
}
