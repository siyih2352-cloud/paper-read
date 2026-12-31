import { z } from 'zod';
import type {
  AiEngineProvider,
  CliEngineKind,
  NoteKind,
  ResearchSkillId,
  SkillInterviewAnswer,
} from '../../shared/types.js';
import {
  launchCliTerminalLogin,
  summarizeAiEngine,
  testAiEngineConnection,
} from '../ai-engine.js';
import {
  WORKBENCH_CHAT_THREAD_ID,
  askPaperChat,
  askWorkbenchChat,
  saveChatAsQaNote,
} from '../paper-chat.js';
import { prepareSkillInterview } from '../skill-runner.js';
import {
  adaptExternalSkillWithAi,
  generateSkillFromInterview,
  getSkillProtocolTemplate,
  prepareSkillCreatorInterview,
  validateSkillMarkdown,
} from '../skill-store.js';
import {
  APP_ONLY,
  errResult,
  okResult,
  type PaperReadToolContext,
} from './context.js';

export function registerAiWorkbenchTools(ctx: PaperReadToolContext): void {
  const {
    server,
    vault,
    configStore,
    skillStore,
    paperChatStore,
    skillJobs,
    cliInstaller,
    ensureScanned,
  } = ctx;

  server.registerTool(
    'app_detect_ai_engines',
    {
      title: 'Detect Local Subscription CLIs & AI Engines',
      description:
        'Detect installed local subscription CLIs (agy, claude, codex, gemini) and report active AI engine summary.',
      inputSchema: {
        probe_versions: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const summary = summarizeAiEngine(configStore.get(), {
          probeVersions: args?.probe_versions !== false,
        });
        return okResult(summary.activeLabel, { summary });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_region_image',
    {
      title: 'Save Cropped Region Image',
      description:
        'Persist a canvas-cropped Figure/Table JPEG into {paper}/assets/regions/ so standalone notes and Obsidian can display it directly.',
      inputSchema: {
        paper_id: z.string().min(1),
        region_id: z.string().min(1),
        data_uri: z.string().min(64),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = vault.saveRegionImage(args.paper_id, args.region_id, args.data_uri);
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_start_cli_install',
    {
      title: 'Install Subscription CLI in Background',
      description:
        'Run the official installer for agy, claude, codex, or gemini asynchronously with progress tracking.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const job = cliInstaller.startInstall(args.kind as CliEngineKind);
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_poll_cli_install',
    {
      title: 'Poll Subscription CLI Install Progress',
      description:
        'Poll background install progress for subscription CLIs and return updated engine summary when finished.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const statuses = cliInstaller.listStatuses();
        const job = args?.kind ? statuses[args.kind as CliEngineKind] : undefined;
        const summary =
          job?.status === 'done'
            ? summarizeAiEngine(configStore.get(), { probeVersions: true })
            : undefined;
        return okResult('ok', { job, statuses, summary });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_cancel_cli_install',
    {
      title: 'Cancel Subscription CLI Install',
      description: 'Cancel an active background CLI installation.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const job = cliInstaller.cancelInstall(args.kind as CliEngineKind);
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_open_cli_login',
    {
      title: 'Open System Terminal for Subscription CLI Login',
      description:
        'Launch the OS terminal running the subscription CLI login flow so the user can complete OAuth authorization in browser without copying commands.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const customPath = configStore.get().aiEngine?.cliPaths?.[args.kind as CliEngineKind];
        const res = launchCliTerminalLogin(args.kind as CliEngineKind, customPath);
        return okResult(res.message, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_test_ai_engine',
    {
      title: 'Test Local AI Engine Connectivity',
      description:
        'Send a lightweight connectivity test to the configured or specified subscription CLI / OpenAI / Ollama provider.',
      inputSchema: {
        provider: z
          .enum(['auto', 'agy', 'claude', 'codex', 'gemini', 'openai', 'ollama'])
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const result = await testAiEngineConnection(
          configStore.get(),
          args?.provider as AiEngineProvider | undefined
        );
        return okResult(
          `${result.providerLabel} 连接成功 (${result.elapsedMs}ms): ${result.reply}`,
          result as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_prepare_skill_interview',
    {
      title: 'Prepare Dynamic /grill-me Interview Questions',
      description:
        'Read previews of the selected paper(s) and generate 2-3 paper-specific /grill-me clarifying questions using the local AI engine.',
      inputSchema: {
        skill_id: z.string().min(1),
        paper_ids: z.array(z.string()).default([]),
        user_input: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const skillSpec = skillStore.getSkill(args.skill_id as ResearchSkillId);
        const result = await prepareSkillInterview({
          vault,
          settings: configStore.get(),
          skillId: args.skill_id as ResearchSkillId,
          skillSpec,
          paperIds: args.paper_ids || [],
          userInput: args.user_input,
        });
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_start_skill_job',
    {
      title: 'Start Async Skill Note Generation Job',
      description:
        'Launch an asynchronous background skill job using the local subscription CLI / API engine to generate and save a categorized Markdown note.',
      inputSchema: {
        skill_id: z.string().min(1),
        paper_ids: z.array(z.string()).default([]),
        user_input: z.string().optional(),
        answers: z
          .array(
            z.object({
              questionId: z.string(),
              question: z.string(),
              selected: z.array(z.string()),
              customText: z.string().optional(),
            })
          )
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const skillSpec = skillStore.getSkill(args.skill_id as ResearchSkillId);
        const job = skillJobs.startJob({
          vault,
          settings: configStore.get(),
          skillId: args.skill_id as ResearchSkillId,
          skillSpec,
          paperIds: args.paper_ids || [],
          userInput: args.user_input,
          answers: args.answers as SkillInterviewAnswer[] | undefined,
        });
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Custom Skill Registry, Protocol Validator & AI Skill Creator ----
  server.registerTool(
    'app_list_skills',
    {
      title: 'List All Skills',
      description:
        'List built-in, overridden, and custom skills stored in Vault .paperread/skills/ along with the PaperRead Skill Protocol v1 template.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', {
        skills: skillStore.listAllSkills(),
        templateMarkdown: getSkillProtocolTemplate(),
      });
    }
  );

  server.registerTool(
    'app_validate_skill',
    {
      title: 'Validate Skill Against PaperRead Protocol v1',
      description:
        'Validate a raw SKILL.md document against PaperRead Skill Protocol v1 and return structured errors and warnings.',
      inputSchema: {
        raw_markdown: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const validation = validateSkillMarkdown(args.raw_markdown);
      return okResult(validation.valid ? 'valid' : 'invalid', {
        validation,
      });
    }
  );

  server.registerTool(
    'app_save_skill',
    {
      title: 'Save Custom or Overridden Skill',
      description:
        'Validate and persist a SKILL.md into Vault .paperread/skills/<name>/SKILL.md.',
      inputSchema: {
        raw_markdown: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = skillStore.saveSkill(args.raw_markdown);
        return okResult(`Saved skill "${res.skill.titleZh}" (${res.skill.id}).`, {
          skill: res.skill,
          validation: res.validation,
          skills: skillStore.listAllSkills(),
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_delete_skill',
    {
      title: 'Delete Custom Skill or Reset Built-in Override',
      description:
        'Delete a custom skill or revert an edited built-in skill back to its bundled default.',
      inputSchema: {
        skill_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = skillStore.deleteOrResetSkill(args.skill_id);
        return okResult(
          res.action === 'reset'
            ? `已将内置技能「${args.skill_id}」恢复为默认版本。`
            : `已删除自定义技能「${args.skill_id}」。`,
          {
            ...res,
            skills: skillStore.listAllSkills(),
          }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_prepare_skill_creator_interview',
    {
      title: 'Prepare /grill-me Interview for AI Skill Creator',
      description:
        'Generate 2-3 clarifying /grill-me questions from a natural-language skill goal.',
      inputSchema: {
        goal: z.string().min(2),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await prepareSkillCreatorInterview({
          settings: configStore.get(),
          goal: args.goal,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_generate_custom_skill',
    {
      title: 'Generate Protocol-Compliant Skill via AI',
      description:
        'Author a PaperRead Skill Protocol v1 SKILL.md from the user goal and /grill-me answers and validate it.',
      inputSchema: {
        goal: z.string().min(2),
        answers: z
          .array(
            z.object({
              questionId: z.string(),
              question: z.string(),
              selected: z.array(z.string()),
              customText: z.string().optional(),
            })
          )
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await generateSkillFromInterview({
          settings: configStore.get(),
          goal: args.goal,
          answers: args.answers as SkillInterviewAnswer[] | undefined,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_adapt_skill_to_protocol',
    {
      title: 'Auto-Adapt External SKILL.md to PaperRead Protocol v1',
      description:
        'Use the configured AI engine to rewrite an imported external SKILL.md so it strictly complies with PaperRead Skill Protocol v1.',
      inputSchema: {
        raw_markdown: z.string().min(10),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const currentValidation = validateSkillMarkdown(args.raw_markdown);
        const res = await adaptExternalSkillWithAi({
          settings: configStore.get(),
          rawMarkdown: args.raw_markdown,
          validation: currentValidation,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Per-Paper Persistent Native AI Chat Tools ----
  server.registerTool(
    'app_get_paper_chat',
    {
      title: 'Get Paper Chat Thread',
      description: 'Read persisted inline AI chat history for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const thread = paperChatStore.getThread(args.paper_id);
        return okResult('ok', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_ask_paper_chat',
    {
      title: 'Ask Inline AI Assistant About Paper',
      description:
        'Ask a contextual question grounded in the paper, current page, and optional selected quote/region using the built-in local AI engine.',
      inputSchema: {
        paper_id: z.string().min(1),
        question: z.string().min(1),
        current_page: z.number().int().min(1).optional(),
        quote: z
          .object({
            page: z.number().int().min(1),
            text: z.string(),
            regionId: z.string().optional(),
            regionLabel: z.string().optional(),
            isWord: z.boolean().optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await askPaperChat({
          vault,
          settings: configStore.get(),
          chatStore: paperChatStore,
          paperId: args.paper_id,
          question: args.question,
          currentPage: args.current_page,
          quote: args.quote,
        });
        return okResult(res.replyMessage.content, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_paper_chat',
    {
      title: 'Clear Paper Chat History',
      description: 'Start a fresh inline AI chat thread for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const thread = paperChatStore.clearThread(args.paper_id);
        return okResult('cleared', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_workbench_chat',
    {
      title: 'Get AI Workbench Chat Thread',
      description: 'Load the persisted multi-paper AI Workbench conversation thread.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const thread = paperChatStore.getThread(WORKBENCH_CHAT_THREAD_ID);
        return okResult('ok', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_ask_workbench_chat',
    {
      title: 'Ask AI Workbench Multi-Paper Chat',
      description:
        'Ask a free-form research question in the AI Workbench with optional 0/1/multi-paper Vault context.',
      inputSchema: {
        question: z.string().min(1),
        paper_ids: z.array(z.string().min(1)).max(8).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await askWorkbenchChat({
          vault,
          settings: configStore.get(),
          chatStore: paperChatStore,
          question: args.question,
          paperIds: args.paper_ids,
        });
        return okResult(res.replyMessage.content, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_workbench_chat',
    {
      title: 'Clear AI Workbench Chat History',
      description: 'Start a fresh conversation in the AI Workbench.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const thread = paperChatStore.clearThread(WORKBENCH_CHAT_THREAD_ID);
        return okResult('cleared', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_chat_as_note',
    {
      title: 'Save Paper Chat as Q&A Note',
      description:
        'Convert the paper inline AI chat thread into a structured Markdown note under notes/qa/.',
      inputSchema: {
        paper_id: z.string().min(1),
        title: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const note = await saveChatAsQaNote({
          vault,
          chatStore: paperChatStore,
          paperId: args.paper_id,
          title: args.title,
        });
        return okResult(`Saved Q&A note ${note.targetId}`, { note });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_list_skill_jobs',
    {
      title: 'List Active and Recent Skill Jobs',
      description: 'Return all active and recently completed background skill jobs.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', { jobs: skillJobs.listJobs() });
    }
  );

  server.registerTool(
    'app_cancel_skill_job',
    {
      title: 'Cancel Running Skill Job',
      description: 'Abort a running background skill job and terminate its subprocess.',
      inputSchema: {
        job_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const job = skillJobs.cancelJob(args.job_id);
      if (!job) return errResult(`Skill job not found: ${args.job_id}`);
      return okResult(job.stageMessage, { job });
    }
  );

  server.registerTool(
    'app_create_note',
    {
      title: 'Create Vault Note',
      description:
        'Create a new categorized Markdown note under notes/ optionally linked to one or more papers.',
      inputSchema: {
        title: z.string().min(1),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional(),
        paper_ids: z.array(z.string().min(1)).optional(),
        tags: z.array(z.string()).optional(),
        initial_content: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.createVaultNote({
          title: args.title,
          kind: args.kind as NoteKind | undefined,
          papers: args.paper_ids,
          tags: args.tags,
          content: args.initial_content,
        });
        return okResult(
          `Created note ${doc.targetId}`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );
}
