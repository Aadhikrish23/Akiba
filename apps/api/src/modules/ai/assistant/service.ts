import {
  type AssistantAction,
  type AssistantMessage,
  type ChatRequest,
  type ChatResponse,
  type ConversationResponse,
  type ConversationSummary,
  type TitleCard,
} from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { notFound } from '../../../lib/errors.js';
import type { Logger } from '../../../lib/logger.js';
import type { TitlesService } from '../../titles/index.js';
import { loadCards } from '../../titles/catalog.js';
import type { ConsentService } from '../consent.js';
import { clip } from '../context/index.js';
import type { ModelProvider } from '../provider/types.js';
import type { RecommendationsService } from '../recommendations/service.js';
import type { UsageService } from '../usage.js';
import type { ActionsService } from './actions.js';
import { groundPlan, isBareConfirmation } from './guard.js';
import { READ_TOOLS } from './plan.js';
import { planTurn } from './planner.js';
import { ASSISTANT_PROMPT_VERSION, buildAssistantPrompt, type PromptTurn } from './prompt.js';
import { loadShelf, loadViewer } from './shelf.js';
import { runCalls } from './tools.js';

const HELP =
  'I did not understand that. Try “What should I watch tonight?”, “Show my backlog”, “Mark Frieren episode 12 watched” or “Rate Dandadan 8”.';
const PRESS_CONFIRM =
  'Typing does not apply anything. To make the change, press Confirm on the card above; Cancel drops it.';

export interface AssistantService {
  chat(userId: string, request: ChatRequest): Promise<ChatResponse>;
  listConversations(userId: string): Promise<ConversationSummary[]>;
  getConversation(userId: string, id: string): Promise<ConversationResponse>;
  deleteConversation(userId: string, id: string): Promise<void>;
}

interface MessageMeta {
  readonly cardIds?: readonly string[];
  readonly tools?: readonly string[];
  readonly model?: string;
  readonly aiWritten?: boolean;
  readonly notice?: string;
}

export function createAssistantService(options: {
  readonly db: DbClient;
  readonly provider: ModelProvider | undefined;
  readonly consent: ConsentService;
  readonly usage: UsageService;
  readonly actions: ActionsService;
  readonly titles: Pick<TitlesService, 'search'>;
  readonly recommendations: Pick<RecommendationsService, 'list'>;
  readonly logger: Logger;
  readonly now?: () => Date;
}): AssistantService {
  const { db, provider, consent, usage, actions, logger } = options;
  const now = options.now ?? (() => new Date());

  async function messageViews(
    userId: string,
    showAdult: boolean,
    rows: readonly {
      id: string;
      role: string;
      content: string;
      meta: unknown;
      createdAt: Date;
    }[],
  ): Promise<AssistantMessage[]> {
    const metas = rows.map((row) => (row.meta ?? {}) as MessageMeta);
    const cardIds = [...new Set(metas.flatMap((meta) => meta.cardIds ?? []))];
    const cards = new Map<string, TitleCard>(
      (await loadCards(db, cardIds, userId, showAdult)).map((card) => [card.id, card]),
    );
    const actionRows = await db.aiAction.findMany({
      where: { userId, messageId: { in: rows.map((row) => row.id) } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, messageId: true },
    });
    const views = await actions.views(
      userId,
      actionRows.map((row) => row.id),
    );
    return rows.map((row, index) => {
      const meta = metas[index] ?? {};
      const attached: AssistantAction[] = actionRows
        .filter((a) => a.messageId === row.id)
        .flatMap((a) => {
          const view = views.get(a.id);
          return view === undefined ? [] : [view];
        });
      return {
        id: row.id,
        role: row.role === 'user' ? 'user' : 'assistant',
        content: row.content,
        createdAt: row.createdAt.toISOString(),
        cards: (meta.cardIds ?? []).flatMap((id) => {
          const card = cards.get(id);
          return card === undefined ? [] : [card];
        }),
        actions: attached,
        aiWritten: meta.aiWritten === true,
      };
    });
  }

  const notice = (kind: 'not_configured' | 'no_consent'): ChatResponse => ({
    data: {
      conversationId: null,
      userMessage: null,
      notice: kind,
      message: {
        id: '00000000-0000-4000-8000-000000000000',
        role: 'assistant',
        content:
          kind === 'not_configured'
            ? 'The assistant is not set up on this server, so I cannot answer. Your list and “For you” picks still work.'
            : 'The assistant is off. Turn it on in Settings under AI features if you want to use it. Nothing is sent anywhere until you do.',
        createdAt: now().toISOString(),
        cards: [],
        actions: [],
        aiWritten: false,
      },
    },
  });

  return {
    async chat(userId, request) {
      if (provider === undefined) return notice('not_configured');
      if (!(await consent.isEnabled(userId, 'assistant'))) return notice('no_consent');

      let conversationId = request.conversationId;
      let history: PromptTurn[] = [];
      let lastAt: Date | undefined;
      if (conversationId !== undefined) {
        const found = await db.aiConversation.findFirst({
          where: { id: conversationId, userId },
          select: { id: true },
        });
        if (found === null) throw notFound();
        const past = await db.aiMessage.findMany({
          where: { conversationId },
          orderBy: { createdAt: 'desc' },
          take: 6,
          select: { role: true, content: true, createdAt: true },
        });
        lastAt = past[0]?.createdAt;
        history = past.reverse().map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
        }));
      }

      const viewer = await loadViewer(db, userId);
      const shelf = await loadShelf(db, viewer);
      const prompt = buildAssistantPrompt({
        shelf,
        history,
        message: request.message,
        today: now(),
      });

      // "Yes" while a change is waiting is answered by code: no model call, no second card.
      const waiting =
        conversationId !== undefined &&
        isBareConfirmation(request.message) &&
        (await db.aiAction.findFirst({
          where: { userId, conversationId, status: 'proposed', expiresAt: { gt: now() } },
          select: { id: true },
        })) !== null;

      // The daily allowance is checked before anything is stored: a refused turn leaves no trace.
      if (!waiting) await usage.consume(userId);

      // Strictly after what is already in the conversation, so the transcript keeps its order.
      const at = new Date(Math.max(now().getTime(), (lastAt?.getTime() ?? 0) + 1));
      if (conversationId === undefined) {
        const created = await db.aiConversation.create({
          data: {
            userId,
            title: clip(request.message.replace(/\s+/g, ' '), 60),
            createdAt: at,
            updatedAt: at,
          },
          select: { id: true },
        });
        conversationId = created.id;
      }
      const convId = conversationId;
      const userRow = await db.aiMessage.create({
        data: { conversationId: convId, role: 'user', content: request.message, createdAt: at },
      });

      const started = Date.now();
      const planned = waiting
        ? undefined
        : await planTurn({
            provider,
            prompt,
            charge: () => usage.consume(userId),
            refund: () => usage.refund(userId),
            record: (used) => usage.record(userId, used),
          });

      let content: string;
      let meta: MessageMeta;
      let proposedSteps: Awaited<ReturnType<typeof runCalls>>['steps'] = [];
      if (planned === undefined) {
        content = PRESS_CONFIRM;
        meta = {};
      } else if (planned.kind === 'plan') {
        const plan = groundPlan(request.message, planned.plan);
        const out = await runCalls(
          {
            db,
            viewer,
            shelf,
            localIds: prompt.localIds,
            titles: options.titles,
            recommendations: options.recommendations,
            now: now(),
          },
          plan.calls,
        );
        proposedSteps = out.steps;
        // "I'll propose ..." from the model is wrong when nothing could be prepared (title not found).
        const proposedNothing =
          out.steps.length === 0 &&
          plan.calls.some((call) => !(READ_TOOLS as readonly string[]).includes(call.tool));
        const say = proposedNothing ? '' : plan.say;
        const lines = [
          ...(say === '' ? [] : [say]),
          ...out.lines,
          ...(out.steps.length === 0
            ? []
            : [
                `I have prepared ${out.steps.length} change${out.steps.length === 1 ? '' : 's'} for you to check below. Nothing changes until you press Confirm.`,
              ]),
        ];
        content = lines.length === 0 ? HELP : lines.join('\n');
        meta = {
          cardIds: out.cards.map((card) => card.id),
          tools: out.tools,
          model: planned.model,
          aiWritten: say !== '',
        };
        logger.info(
          {
            feature: 'assistant',
            promptVersion: ASSISTANT_PROMPT_VERSION,
            model: planned.model,
            modelCalls: planned.calls,
            tools: out.tools,
            proposed: out.steps.length,
            latencyMs: Date.now() - started,
            outcome: 'ok',
          },
          'ai call finished',
        );
      } else if (planned.kind === 'invalid') {
        content = HELP;
        meta = { model: planned.model };
        logger.warn(
          { feature: 'assistant', modelCalls: planned.calls, outcome: 'invalid' },
          'ai call finished',
        );
      } else {
        content =
          'I could not reach the AI service just now, so nothing was done and your list is unchanged. Please try again in a moment.';
        meta = {};
        logger.warn(
          {
            feature: 'assistant',
            kind: planned.failure,
            outcome: 'failed',
            latencyMs: Date.now() - started,
          },
          'ai call failed',
        );
      }

      const assistantRow = await db.aiMessage.create({
        data: {
          conversationId: convId,
          role: 'assistant',
          content,
          meta: { ...meta },
          createdAt: new Date(Math.max(now().getTime(), at.getTime() + 1)),
        },
      });
      if (proposedSteps.length > 0) {
        const actionId = await actions.propose({
          userId,
          conversationId: convId,
          steps: proposedSteps,
        });
        await actions.attach(actionId, assistantRow.id);
      }
      await db.aiConversation.update({ where: { id: convId }, data: { updatedAt: now() } });

      const [userMessage, message] = await messageViews(userId, viewer.showAdult, [
        userRow,
        assistantRow,
      ]);
      if (userMessage === undefined || message === undefined) throw new Error('message not stored');
      return { data: { conversationId: convId, userMessage, message, notice: null } };
    },

    async listConversations(userId) {
      const rows = await db.aiConversation.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        take: 30,
        select: { id: true, title: true, updatedAt: true },
      });
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: row.updatedAt.toISOString(),
      }));
    },

    async getConversation(userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
      const conversation = await db.aiConversation.findFirst({
        where: { id, userId },
        select: { id: true, title: true, updatedAt: true },
      });
      if (conversation === null) throw notFound();
      const rows = await db.aiMessage.findMany({
        where: { conversationId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const viewer = await loadViewer(db, userId);
      return {
        data: {
          id: conversation.id,
          title: conversation.title,
          updatedAt: conversation.updatedAt.toISOString(),
          messages: await messageViews(userId, viewer.showAdult, rows),
        },
      };
    },

    async deleteConversation(userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
      const result = await db.aiConversation.deleteMany({ where: { id, userId } });
      if (result.count === 0) throw notFound();
    },
  };
}
