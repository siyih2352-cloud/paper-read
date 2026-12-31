import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { PAPERREAD_VERSION } from '../../shared/version';

export interface HostCapabilitiesSummary {
  canSendMessage: boolean;
  canUpdateContext: boolean;
  canOpenLinks: boolean;
  connected: boolean;
}

export interface ToolResultEnvelope {
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export class PaperReadHostBridge {
  private app: App;
  private caps: HostCapabilitiesSummary = {
    canSendMessage: false,
    canUpdateContext: false,
    canOpenLinks: false,
    connected: false,
  };
  private onToolResultCallback?: (result: ToolResultEnvelope) => void;
  private onToolInputCallback?: (args: Record<string, unknown>) => void;

  constructor() {
    this.app = new App({ name: 'PaperRead', version: PAPERREAD_VERSION }, {});
  }

  setHandlers(handlers: {
    onToolResult?: (result: ToolResultEnvelope) => void;
    onToolInput?: (args: Record<string, unknown>) => void;
  }) {
    this.onToolResultCallback = handlers.onToolResult;
    this.onToolInputCallback = handlers.onToolInput;
  }

  async connect(): Promise<HostCapabilitiesSummary> {
    this.app.ontoolinput = (params) => {
      this.onToolInputCallback?.((params?.arguments || {}) as Record<string, unknown>);
    };

    this.app.ontoolresult = (result) => {
      this.onToolResultCallback?.(result as ToolResultEnvelope);
    };

    this.app.onhostcontextchanged = (ctx) => {
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
        document.documentElement.setAttribute('data-theme', ctx.theme);
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    try {
      await this.app.connect();
      const ctx = this.app.getHostContext();
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
        document.documentElement.setAttribute('data-theme', ctx.theme);
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
      const hostCaps = this.app.getHostCapabilities() as Record<string, unknown> | undefined;
      this.caps = {
        connected: true,
        canSendMessage: Boolean(hostCaps?.message),
        canUpdateContext: Boolean(hostCaps?.updateModelContext),
        canOpenLinks: Boolean(hostCaps?.openLinks),
      };
    } catch {
      // Standalone browser preview fallback
      const isDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
      this.caps = {
        connected: false,
        canSendMessage: false,
        canUpdateContext: false,
        canOpenLinks: true,
      };
    }

    return this.caps;
  }

  getCapabilities(): HostCapabilitiesSummary {
    return this.caps;
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const res = (await this.app.callServerTool({
      name,
      arguments: args,
    })) as ToolResultEnvelope;

    if (res?.isError) {
      const errText =
        res.content?.find((c) => c.type === 'text')?.text || `Tool ${name} failed`;
      throw new Error(errText);
    }

    if (res?.structuredContent !== undefined) {
      return res.structuredContent as T;
    }

    const text = res?.content?.find((c) => c.type === 'text')?.text;
    if (text) {
      try {
        return JSON.parse(text) as T;
      } catch {
        return { text } as unknown as T;
      }
    }
    return {} as T;
  }

  async sendMessageToChat(
    text: string,
    options?: { target?: 'current' | 'new' }
  ): Promise<{ conversationId?: string }> {
    if (!this.caps.canSendMessage) {
      throw new Error('当前全屏视图没有绑定的对话窗口，请在对话旁侧边栏打开 PaperRead 后使用。');
    }
    const payload: Record<string, unknown> = {
      role: 'user',
      content: [{ type: 'text', text }],
    };
    if (options?.target === 'new') {
      payload._meta = {
        'com.google.antigravity/message': { target: 'new' },
      };
    }
    const res = (await this.app.sendMessage(
      payload as unknown as Parameters<App['sendMessage']>[0]
    )) as { _meta?: Record<string, Record<string, unknown>> } | undefined;
    const convId = res?._meta?.['com.google.antigravity/message']?.conversationId;
    return {
      conversationId: typeof convId === 'string' ? convId : undefined,
    };
  }

  async attachContextPill(params: {
    label: string;
    description: string;
    text: string;
  }): Promise<void> {
    await this.attachContextPills([params]);
  }

  async attachContextPills(
    items: Array<{
      label: string;
      description: string;
      text: string;
    }>,
    groupLabel?: string
  ): Promise<void> {
    if (!this.caps.canUpdateContext) {
      throw new Error('当前视图不支持挂载对话上下文，请在对话旁侧边栏使用。');
    }
    await this.app.updateModelContext({
      content: items.map(
        (params) =>
          ({
            type: 'text',
            text: params.text,
            _meta: {
              'com.google.antigravity/ui': {
                label: params.label,
                description: params.description,
                ...(groupLabel && items.length >= 2
                  ? { group: { label: groupLabel } }
                  : {}),
              },
            },
          }) as unknown as { type: 'text'; text: string }
      ),
    });
  }

  async clearContextPills(): Promise<void> {
    if (!this.caps.canUpdateContext) return;
    await this.app.updateModelContext({ content: [] });
  }

  async openFileInHost(absPath: string): Promise<boolean> {
    if (!this.caps.connected) return false;
    try {
      const uri = `file://${encodeURI(absPath)}`;
      const res = await this.app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        } as unknown as Parameters<App['request']>[0],
        z.object({ isError: z.boolean().optional() }).passthrough()
      );
      return !res?.isError;
    } catch {
      return false;
    }
  }

  async openExternalLink(url: string): Promise<void> {
    if (this.caps.canOpenLinks && this.caps.connected) {
      await this.app.openLink({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}
