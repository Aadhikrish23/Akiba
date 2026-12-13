import {
  type AssistantAction,
  type AssistantMessage,
  type ChatRequest,
  type ChatResponse,
  type ConversationResponse,
  type ConversationSummary,
  titleNameIn,
  type TitleCard,
  type TitleLanguage,
} from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import type { ErrorReporter } from '../../../lib/errorReport.js';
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
import {
  groundPlan,
  groundingFor,
  isBareConfirmation,
  looksNonEnglish,
  moodOf,
  ratingSaid,
  recWants,
} from './guard.js';
import { READ_TOOLS, type Plan } from './plan.js';
import { planTurn } from './planner.js';
import { ASSISTANT_PROMPT_VERSION, buildAssistantPrompt, type PromptTurn } from './prompt.js';
import { recentFocus } from './focus.js';
import { createHash } from 'node:crypto';
import { cleanLead, translateLines, writeLead } from './lead.js';
import { createTtlCache } from './ttlCache.js';
import { loadShelf, loadViewer } from './shelf.js';
import { isBareDecline, smallTalkReply } from './smalltalk.js';
import { runCalls, type ChosenTitle, type StoredStep, type ToolContext } from './tools.js';
import { partOf, pickByLabel, pickFromCards } from './clarify.js';

const HELP =
  'I did not understand that. Try “What should I watch tonight?”, “Show my backlog”, “Mark Frieren episode 12 watched” or “Rate Dandadan 8”.';
const INVALID = 'I could not work that out. Try saying it another way.';
const PRESS_CONFIRM =
  'Typing does not apply it. Press Confirm on the card above to make the change, or Cancel to drop it.';
const NOTHING_WAITING = 'Nothing is waiting to confirm.';
const LEFT_IT = 'Okay, I left it. Nothing changed.';

export interface AssistantService {
  chat(userId: string, request: ChatRequest): Promise<ChatResponse>;
  listConversations(userId: string): Promise<ConversationSummary[]>;
  getConversation(userId: string, id: string): Promise<ConversationResponse>;
  deleteConversation(userId: string, id: string): Promise<void>;
  /** The user says a reply was not right: the question and reply go to the error report. */
  report(userId: string, messageId: string, note?: string): Promise<void>;
}

interface MessageMeta {
  readonly cardIds?: readonly string[];
  readonly tools?: readonly string[];
  readonly model?: string;
  readonly aiWritten?: boolean;
  readonly notice?: string;
  readonly clarify?: boolean;
  readonly failed?: boolean;
  /** The title the user picked on a "which one?" this turn: remembered for the rest of the chat. */
  readonly chosen?: { titleId: string; name: string; names: string[]; detail?: string };
}

/** When other offered entries share the picked one's name: the facts that tell it apart. */
function detailOf(
  picked: TitleCard,
  offered: readonly TitleCard[],
  language: TitleLanguage,
): string | undefined {
  const name = titleNameIn(picked, language);
  const twins = offered.filter((card) => titleNameIn(card, language) === name);
  if (twins.length < 2) return undefined;
  const total = picked.episodesTotal;
  return [
    partOf(picked) ?? (twins.some((card) => partOf(card) !== undefined) ? 'Part 1' : undefined),
    picked.format ?? picked.kind.toUpperCase(),
    picked.seasonYear,
    total === null ? undefined : `${total} episode${total === 1 ? '' : 's'}`,
  ]
    .filter((part) => part !== undefined && part !== null)
    .join(' · ');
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
  /** Ask the model for a one-sentence lead-in on lookup answers (a second model call). */
  readonly writeLeadIn?: boolean;
  /** Where technical failures and user reports go (off unless configured). */
  readonly reporter?: ErrorReporter;
}): AssistantService {
  const { db, provider, consent, usage, actions, logger } = options;
  const now = options.now ?? (() => new Date());
  // Exactly the same prompt answered a moment ago (same shelf, same day, same words) needs no new
  // model call. Only plans that just read are kept: a change is always planned fresh.
  const planCache = createTtlCache<Plan>({ ttlMs: 10 * 60_000, max: 300 });
  const leadCache = createTtlCache<string>({ ttlMs: 10 * 60_000, max: 300 });
  const digest = (...parts: readonly string[]): string =>
    createHash('sha256').update(parts.join('|')).digest('hex');
  const reporter: ErrorReporter = options.reporter ?? { enabled: false, report: () => undefined };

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
        clarify: meta.clarify === true,
        failed: meta.failed === true,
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
            ? 'The assistant is not set up on this server, so I cannot answer. Your shelf and “For you” picks still work.'
            : 'The assistant is off. Turn it on in Settings under AI features if you want to use it. Nothing is sent anywhere until you do.',
        createdAt: now().toISOString(),
        cards: [],
        actions: [],
        aiWritten: false,
        clarify: false,
        failed: false,
      },
    },
  });

  const CORRECTING =
    /\b(?:wait|actually|instead|make it|change (?:it|that)|not \d|i meant|scratch that|no,? )/i;

  /** Cancel the waiting proposal a new one corrects, and carry its other steps into the new one. */
  async function supersedePending(
    userId: string,
    conversationId: string,
    next: readonly StoredStep[],
    message: string,
  ): Promise<StoredStep[]> {
    if (next.length === 0) return [...next];
    const waiting = await db.aiAction.findMany({
      where: { userId, conversationId, status: 'proposed', expiresAt: { gt: now() } },
      orderBy: { createdAt: 'asc' },
    });
    const merged: StoredStep[] = [...next];
    for (const row of waiting) {
      const old = Array.isArray(row.steps) ? (row.steps as unknown as StoredStep[]) : [];
      const sameTitle = old.some((step) => next.some((n) => n.titleId === step.titleId));
      if (!sameTitle && !CORRECTING.test(message)) continue;
      await actions.cancel(userId, row.id).catch(() => undefined);
      const carried = old.filter(
        (step) =>
          !next.some((n) => n.titleId === step.titleId && n.tool === step.tool) &&
          !merged.some((m) => m.titleId === step.titleId && m.tool === step.tool),
      );
      merged.unshift(...carried);
    }
    return merged;
  }

  return {
    async chat(userId, request) {
      if (provider === undefined) return notice('not_configured');
      if (!(await consent.isEnabled(userId, 'assistant'))) return notice('no_consent');

      let conversationId = request.conversationId;
      let history: PromptTurn[] = [];
      let lastAt: Date | undefined;
      let cardTitleIds: string[] = [];
      let lastCardIds: string[] = [];
      let lastClarify = false;
      let previousAsk: string | undefined;
      let remembered: ChosenTitle[] = [];
      if (conversationId !== undefined) {
        const found = await db.aiConversation.findFirst({
          where: { id: conversationId, userId },
          select: { id: true },
        });
        if (found === null) throw notFound();
        const past = await db.aiMessage.findMany({
          where: { conversationId },
          orderBy: { createdAt: 'desc' },
          take: 24,
          select: { role: true, content: true, createdAt: true, meta: true },
        });
        remembered = past.flatMap((m) => {
          const chosen = ((m.meta ?? {}) as MessageMeta).chosen;
          return chosen === undefined ? [] : [chosen];
        });
        lastAt = past[0]?.createdAt;
        const lastReply = past.find((m) => m.role !== 'user');
        lastCardIds = [...(((lastReply?.meta ?? {}) as MessageMeta).cardIds ?? [])];
        lastClarify = ((lastReply?.meta ?? {}) as MessageMeta).clarify === true;
        previousAsk = past.find((m) => m.role === 'user')?.content;
        const recent = past.slice(0, 6);
        cardTitleIds = recent.flatMap((m) => ((m.meta ?? {}) as MessageMeta).cardIds ?? []);
        history = recent.reverse().map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
        }));
      }

      const viewer = await loadViewer(db, userId);

      // Short answers that code gives itself: no model, no quota, and they work while the model is down.
      const pending =
        conversationId === undefined
          ? null
          : await db.aiAction.findFirst({
              where: { userId, conversationId, status: 'proposed', expiresAt: { gt: now() } },
              select: { id: true },
            });
      let local: string | undefined;
      if (isBareConfirmation(request.message)) {
        // "Yes" never applies anything: the Confirm button does.
        local = pending === null ? NOTHING_WAITING : PRESS_CONFIRM;
      } else if (pending !== null && isBareDecline(request.message)) {
        await actions.cancel(userId, pending.id);
        local = LEFT_IT;
      } else {
        local = smallTalkReply(request.message);
      }

      // What the planner and the guards read. After a "which one?", picking an option answers the
      // earlier request, so the pick is read together with it ("rate my hero 7" + the season chosen).
      let asked = request.message;
      let shelf: Awaited<ReturnType<typeof loadShelf>> = [];
      let prompt: ReturnType<typeof buildAssistantPrompt> | undefined;
      let pickedOption: ToolContext['picked'];
      if (local === undefined) {
        shelf = await loadShelf(db, viewer);
        const cardRows = new Map(
          (await loadCards(db, lastCardIds, userId, viewer.showAdult)).map((card) => [
            card.id,
            card,
          ]),
        );
        if (lastClarify && previousAsk !== undefined) {
          const typed = request.message.trim().toLowerCase();
          let picked = [...cardRows.values()].find((card) =>
            [card.titleRomaji, card.titleEnglish, card.titleNative].some(
              (name) => name !== null && name.trim().toLowerCase() === typed,
            ),
          );
          // An answer in words ("the first one, the tv show") is read against the options shown.
          // Only the first clause counts as the answer; whatever follows is a new question.
          let rest = '';
          picked ??= pickByLabel(request.message, [...cardRows.values()]);
          if (picked === undefined) {
            const clause = /^(.*?)(?:[.?!;]| and | also | then |$)(.*)$/is.exec(request.message);
            const answer = (clause?.[1] ?? '').trim();
            if (answer !== '' && answer.split(/\s+/).length <= 8) {
              picked = pickFromCards(
                answer,
                lastCardIds.flatMap((id) => {
                  const card = cardRows.get(id);
                  return card === undefined ? [] : [card];
                }),
              );
              rest = (clause?.[2] ?? '').replace(/^[\s,.;:!?-]+/, '').trim();
            }
          }
          if (picked !== undefined) {
            const detail = detailOf(picked, [...cardRows.values()], viewer.language);
            pickedOption = {
              ...(detail === undefined ? {} : { detail }),
              titleId: picked.id,
              name: titleNameIn(picked, viewer.language),
              names: [picked.titleRomaji, picked.titleEnglish, picked.titleNative].filter(
                (n): n is string => n !== null,
              ),
            };
            asked = `${previousAsk} (I mean “${titleNameIn(picked, viewer.language)}”)${rest === '' ? '' : `. ${rest}`}`;
          }
        }
        prompt = buildAssistantPrompt({
          shelf,
          history,
          message: asked,
          today: now(),
          // What the last reply showed is what "it" means: older mentions only count when it showed nothing.
          focusTitleIds: recentFocus(shelf, history, cardTitleIds).filter(
            (id) => lastCardIds.length === 0 || lastCardIds.includes(id),
          ),
          lastCards: lastCardIds.flatMap((id) => {
            const card = cardRows.get(id);
            return card === undefined
              ? []
              : [{ titleId: id, name: titleNameIn(card, viewer.language) }];
          }),
        });
        // The daily allowance is checked before anything is stored: a refused turn leaves no trace.
        await usage.consume(userId);
      }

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
      const planKey = prompt === undefined ? undefined : digest(prompt.system, prompt.user);
      const cachedPlan = planKey === undefined ? undefined : planCache.get(planKey);
      let modelled: Awaited<ReturnType<typeof planTurn>> | undefined;
      if (prompt === undefined) {
        modelled = undefined;
      } else if (cachedPlan !== undefined) {
        // The same question was just answered: reuse the plan and give the allowance back.
        await usage.refund(userId).catch(() => undefined);
        modelled = { kind: 'plan', plan: cachedPlan, model: 'cache', calls: 0 };
      } else {
        modelled = await planTurn({
          provider,
          prompt,
          charge: () => usage.consume(userId),
          refund: () => usage.refund(userId),
          record: (used) => usage.record(userId, used),
        });
        if (
          modelled.kind === 'plan' &&
          planKey !== undefined &&
          modelled.plan.calls.every((call) => (READ_TOOLS as readonly string[]).includes(call.tool))
        ) {
          planCache.set(planKey, modelled.plan);
        }
      }

      // When the model answered twice with something unusable, a question code can read by itself
      // ("is aot done airing") is still answered from its words.
      const rescued = ((): Plan | undefined => {
        if (modelled?.kind !== 'invalid' || prompt === undefined) return undefined;
        const grounding = groundingFor(asked, prompt, shelf);
        const byWords = groundPlan(asked, { say: '', calls: [] }, grounding);
        if (byWords.calls.length > 0) return byWords;
        // A title the message names is looked up rather than refused.
        return grounding.namesTitle === true && grounding.referent !== undefined
          ? { say: '', calls: [{ tool: 'title_details', title: grounding.referent }] }
          : undefined;
      })();
      const planned: typeof modelled =
        modelled?.kind === 'invalid' && rescued !== undefined && rescued.calls.length > 0
          ? { kind: 'plan', plan: rescued, model: modelled.model, calls: modelled.calls }
          : modelled;

      let content: string;
      let meta: MessageMeta;
      let proposedSteps: Awaited<ReturnType<typeof runCalls>>['steps'] = [];
      if (planned === undefined) {
        content = local ?? HELP;
        meta = {};
      } else if (planned.kind === 'plan') {
        const plan = groundPlan(
          asked,
          planned.plan,
          prompt === undefined ? {} : groundingFor(asked, prompt, shelf),
        );
        const saidRating = ratingSaid(asked);
        const out = await runCalls(
          {
            db,
            viewer,
            shelf,
            localIds: prompt?.localIds ?? new Map(),
            ...(pickedOption === undefined ? {} : { picked: pickedOption }),
            chosen: remembered,
            wants: recWants(asked),
            mood: moodOf(asked),
            ...(saidRating === undefined ? {} : { ratingSaid: saidRating }),
            titles: options.titles,
            recommendations: options.recommendations,
            now: now(),
          },
          plan.calls,
        );
        // A correction ("make it a 9 not 10") replaces the card it corrects: that card is cancelled and
        // the new one keeps its other lines, so there is never a second live Confirm for one change.
        const steps = await supersedePending(userId, convId, out.steps, asked);
        proposedSteps = steps;
        // "I'll propose ..." from the model is wrong when nothing could be prepared (title not found).
        const proposedNothing =
          steps.length === 0 &&
          plan.calls.some((call) => !(READ_TOOLS as readonly string[]).includes(call.tool));
        let say = proposedNothing ? '' : plan.say;
        const picks = out.tools.some((tool) => tool === 'recommendations' || tool === 'tonight');
        // The sentence above a list of picks may only be about what the list holds.
        if (picks && say !== '' && !looksNonEnglish(request.message))
          say = cleanLead(say, asked, out.lines) ?? '';
        if (
          options.writeLeadIn === true &&
          say === '' &&
          local === undefined &&
          steps.length === 0 &&
          !out.clarify &&
          out.lines.length > 0 &&
          // A lead-in comments on picks; on a plain fact answer it only adds noise ("fits your taste").
          picks
        ) {
          const leadKey = digest(request.message, out.lines.join(' | '));
          const cachedLead = leadCache.get(leadKey);
          say =
            cachedLead ??
            (await writeLead({
              provider,
              message: request.message,
              lines: out.lines,
              charge: () => usage.consume(userId),
              refund: () => usage.refund(userId),
              record: (used) => usage.record(userId, used),
            })) ??
            '';
          if (say !== '' && cachedLead === undefined) leadCache.set(leadKey, say);
        }
        // A question in another language gets all of its answer in that language.
        let factLines = [
          ...out.lines,
          ...(steps.length === 0
            ? []
            : [
                `I have prepared ${steps.length} change${steps.length === 1 ? '' : 's'} for you to check below. Press Confirm to apply ${steps.length === 1 ? 'it' : 'them'}.`,
              ]),
        ];
        if (local === undefined && looksNonEnglish(request.message) && factLines.length > 0) {
          const translated = await translateLines({
            provider,
            message: request.message,
            lines: factLines,
            charge: () => usage.consume(userId),
            refund: () => usage.refund(userId),
            record: (used) => usage.record(userId, used),
          });
          if (translated !== undefined) {
            factLines = [...translated];
            say = '';
          }
        }
        const lines = [...(say === '' ? [] : [say]), ...factLines];
        content = lines.length === 0 ? HELP : [...new Set(lines)].join('\n');
        meta = {
          // The pick the opening sentence names is shown first.
          cardIds: [...out.cards]
            .sort(
              (a, b) =>
                Number(say.includes(titleNameIn(b, viewer.language))) -
                Number(say.includes(titleNameIn(a, viewer.language))),
            )
            .map((card) => card.id),
          tools: out.tools,
          model: planned.model,
          aiWritten: say !== '',
          clarify: out.clarify,
          ...(pickedOption === undefined
            ? {}
            : {
                chosen: {
                  titleId: pickedOption.titleId,
                  name: pickedOption.name,
                  names: [...pickedOption.names],
                  ...(pickedOption.detail === undefined ? {} : { detail: pickedOption.detail }),
                },
              }),
        };
        logger.info(
          {
            feature: 'assistant',
            promptVersion: ASSISTANT_PROMPT_VERSION,
            model: planned.model,
            modelCalls: planned.calls,
            tools: out.tools,
            proposed: steps.length,
            latencyMs: Date.now() - started,
            outcome: 'ok',
          },
          'ai call finished',
        );
      } else if (planned.kind === 'invalid') {
        content = INVALID;
        meta = { model: planned.model, failed: true };
        reporter.report({
          level: 'warning',
          message: 'assistant: the model gave no usable plan',
          tags: {
            kind: 'invalid',
            model: planned.model,
            promptVersion: String(ASSISTANT_PROMPT_VERSION),
          },
          extra: { problems: planned.problems, modelCalls: planned.calls },
        });
        logger.warn(
          {
            feature: 'assistant',
            modelCalls: planned.calls,
            problems: planned.problems,
            outcome: 'invalid',
          },
          'ai call finished',
        );
      } else {
        content =
          'I could not reach the AI service just now, so nothing was done and your shelf is unchanged. Please try again in a moment.';
        meta = { failed: true };
        reporter.report({
          level: 'error',
          message: 'assistant: the AI service failed',
          tags: { kind: planned.failure, promptVersion: String(ASSISTANT_PROMPT_VERSION) },
          extra: { latencyMs: Date.now() - started },
        });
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

    async report(userId, messageId, note) {
      // Only a reply in this user's own conversation can be reported.
      const reply = await db.aiMessage.findFirst({
        where: { id: messageId, role: 'assistant', conversation: { userId } },
        select: { id: true, content: true, meta: true, conversationId: true, createdAt: true },
      });
      if (reply === null) throw notFound();
      const asked = await db.aiMessage.findFirst({
        where: {
          conversationId: reply.conversationId,
          role: 'user',
          createdAt: { lt: reply.createdAt },
        },
        orderBy: { createdAt: 'desc' },
        select: { content: true },
      });
      const meta = (reply.meta ?? {}) as MessageMeta;
      // The user chose to report this one, so its text may be sent.
      reporter.report({
        level: 'info',
        message: 'assistant: reported by the user as not working properly',
        tags: {
          kind: 'user_report',
          failed: String(meta.failed === true),
          tools: (meta.tools ?? []).join(',') || 'none',
          promptVersion: String(ASSISTANT_PROMPT_VERSION),
        },
        extra: {
          question: clip(asked?.content ?? '', 500),
          reply: clip(reply.content, 800),
          note: note === undefined ? undefined : clip(note, 500),
          model: meta.model,
        },
      });
      logger.info(
        { feature: 'assistant', outcome: 'user_report', failed: meta.failed === true },
        'assistant reply reported by the user',
      );
    },

    async deleteConversation(userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
      const result = await db.aiConversation.deleteMany({ where: { id, userId } });
      if (result.count === 0) throw notFound();
    },
  };
}
