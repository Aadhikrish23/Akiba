import { ApiError, NetworkError } from '@akiba/api-client';
import type { AssistantAction, AssistantMessage } from '@akiba/shared';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ChatHeader } from '../components/assistant/ChatHeader';
import { EmptyState } from '../components/assistant/EmptyState';
import { ErrorCard } from '../components/assistant/ErrorCard';
import { EntryFrame, LogEntry } from '../components/assistant/LogEntry';
import { PromptInput } from '../components/assistant/PromptInput';
import { TurnOn } from '../components/assistant/TurnOn';
import { TypingIndicator } from '../components/assistant/TypingIndicator';
import { Notice } from '../components/ui';
import { useAiAccess } from '../lib/aiAccess';
import { describeError } from '../lib/errors';
import { useHeadingFocus, usePageTitle } from '../lib/page';

const DRAFT_KEY = 'akiba.assistant.draft';
const CONVERSATION_KEY = 'akiba.assistant.conversation';

function readStored(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeDraft(draft: string): void {
  try {
    if (draft === '') sessionStorage.removeItem(DRAFT_KEY);
    else sessionStorage.setItem(DRAFT_KEY, draft);
  } catch {
    // Storage can be blocked; the draft then lives only on the page.
  }
}

/** What a failed turn says. The quota and offline cases get their own plain sentences. */
function failureText(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return error.code === 'AI_QUOTA_EXCEEDED'
      ? 'You have used today’s AI allowance. It starts again tomorrow. Your shelf and “For you” picks still work.'
      : 'Too many requests just now. Wait a moment and try again.';
  }
  return describeError(error).message;
}

/** Sending the same words again can only help when the request never got a real answer. */
function canRetry(error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500;
  return error instanceof NetworkError;
}

interface Failure {
  title?: string;
  text: string;
  retry: boolean;
}

/** One line of the log. A local one is a message of yours the server has not answered yet. */
interface Entry {
  message: AssistantMessage;
  local?: 'sending' | 'failed';
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** A phone keyboard pops up on focus; only a mouse-and-keyboard device gets the box refocused. */
function hasFinePointer(): boolean {
  if (typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(pointer: coarse)').matches;
}

/** One log line. Memoised: typing in the box changes the draft, never the messages. */
const Row = memo(function Row({
  message,
  local,
  language,
  onPick,
  onAnswered,
  onAction,
  onReport,
  settled,
}: {
  message: AssistantMessage;
  local: Entry['local'];
  /** A later message exists: a "which one?" on this one is no longer open. */
  settled: boolean;
  language: NonNullable<Parameters<typeof LogEntry>[0]['language']>;
  onPick: (name: string) => void;
  onAnswered: () => void;
  onAction: (messageId: string, action: AssistantAction) => void;
  onReport: (messageId: string, note?: string) => Promise<void>;
}) {
  return (
    <LogEntry
      message={message}
      time={timeOf(message.createdAt)}
      language={language}
      {...(local === undefined ? {} : { note: local === 'sending' ? 'sending…' : 'not sent' })}
      onPick={onPick}
      settled={settled}
      onReport={onReport}
      onAnswered={onAnswered}
      onAction={(updated) => {
        onAction(message.id, updated);
      }}
    />
  );
});

/**
 * The assistant (FR-AI-011..024): one command-log chat, no streaming, one reply per message. It can
 * look things up and prepare changes; a change only happens when its card's Confirm is pressed.
 */
export function AssistantPage() {
  usePageTitle('Assistant');
  const heading = useHeadingFocus<HTMLHeadingElement>();
  const { client, profile } = useAuth();
  const { access, refresh } = useAiAccess();
  const turnedOff = useRef(false);
  const location = useLocation();
  const language = profile?.titleLanguage ?? 'romaji';
  const [entries, setEntries] = useState<Entry[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(() =>
    readStored(CONVERSATION_KEY),
  );
  const [restoring, setRestoring] = useState(() => readStored(CONVERSATION_KEY) !== null);
  const [draft, setDraft] = useState(() => readStored(DRAFT_KEY) ?? '');
  // The Ask button on Home and Shelf suggests a question: it shows as the box's placeholder, never
  // as text the visitor has to clear.
  const suggestion = (() => {
    const state = location.state as { prompt?: unknown } | null;
    return typeof state?.prompt === 'string' ? state.prompt : undefined;
  })();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const pendingRef = useRef(false);
  const lastRetry = useRef<{ text: string; id: string } | null>(null);
  const localCount = useRef(0);
  const clearing = useRef(false);
  const startId = useRef(conversationId);
  const latest = useRef({ draft, conversationId });
  latest.current = { draft, conversationId };
  // Keep the newest message in view: when one is added or the wait starts or ends, not when a
  // card inside an old message only changes its state.
  const hasFailure = failure !== null;
  const lastIsReply = entries.length > 0 && entries[entries.length - 1]?.message.role !== 'user';
  useEffect(() => {
    const el = log.current;
    if (el === null || typeof el.scrollTo !== 'function') return;
    const toEnd = (): void => {
      el.scrollTo({ top: el.scrollHeight });
    };
    // A new reply is read from its first line: its top goes to the top of the log, so a long
    // answer never starts out of sight. Everything else (your message, the wait) follows the end.
    const toReplyStart = (): void => {
      const articles = el.querySelectorAll(':scope > article');
      const last = articles[articles.length - 1];
      if (last === undefined) return toEnd();
      const top = last.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      el.scrollTo({ top: Math.max(0, top - 8) });
    };
    const follow = lastIsReply && !pending && !hasFailure ? toReplyStart : toEnd;
    follow();
    // Cards and covers settle a moment after the text: follow the growth once more.
    const frame = requestAnimationFrame(follow);
    const later = window.setTimeout(follow, 250);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(later);
    };
  }, [entries.length, pending, hasFailure, lastIsReply]);

  // Arriving from another page keeps that page's scroll: start at the top so the title shows.
  useEffect(() => {
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  }, []);

  // An unsent message survives a reload; it is cleared once it is sent.
  // Saved 300 ms after the last keystroke (and once more on leaving), not on every key.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      storeDraft(draft);
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [draft]);
  useEffect(
    () => () => {
      storeDraft(latest.current.draft);
    },
    [],
  );

  // After Turn off the header is gone: the keyboard goes to the page title.
  useEffect(() => {
    if (access !== 'off' || !turnedOff.current) return;
    turnedOff.current = false;
    heading.current?.focus();
  }, [access, heading]);

  useEffect(() => {
    if (!hasFinePointer()) return;
    const el = input.current;
    if (el === null) return;
    // preventScroll: focusing must not scroll the page past the title.
    el.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [access]);

  // The current chat survives leaving the page and a reload: only its id is kept here, the
  // messages come back from the server.
  useEffect(() => {
    try {
      if (conversationId === null) sessionStorage.removeItem(CONVERSATION_KEY);
      else sessionStorage.setItem(CONVERSATION_KEY, conversationId);
    } catch {
      // Storage can be blocked; the chat then lives only on the page.
    }
  }, [conversationId]);

  useEffect(() => {
    const id = startId.current;
    if (access !== 'on' || id === null) return;
    let live = true;
    client.ai
      .conversation(id)
      .then((data) => {
        if (!live) return;
        setEntries((current) =>
          current.length === 0 ? data.messages.map((message) => ({ message })) : current,
        );
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (isNotFound(error)) setConversationId((current) => (current === id ? null : current));
        else setFailure({ text: failureText(error), retry: false });
      })
      .finally(() => {
        if (live) setRestoring(false);
      });
    return () => {
      live = false;
    };
  }, [access, client]);

  const markFailed = useCallback((localId: string, message: string) => {
    setEntries((current) =>
      current.map((e) => (e.message.id === localId ? { ...e, local: 'failed' } : e)),
    );
    // The words go back in the box, unless something else has been typed there meanwhile.
    setDraft((current) => (current === '' ? message : current));
  }, []);

  // A reply in the chat can change an earlier proposal on the server (typing "no" cancels the one
  // that waits): read the states again and merge only the action statuses into the log.
  const refreshActions = useCallback(
    (id: string) => {
      client.ai
        .conversation(id)
        .then((data) => {
          const status = new Map<string, AssistantAction>();
          for (const m of data.messages) for (const a of m.actions) status.set(a.id, a);
          setEntries((current) => {
            let changed = false;
            const next = current.map((e) => {
              if (e.message.actions.length === 0) return e;
              const actions = e.message.actions.map((a) => {
                const fresh = status.get(a.id);
                if (fresh === undefined || fresh.status === a.status) return a;
                changed = true;
                return { ...a, status: fresh.status, undoableUntil: fresh.undoableUntil };
              });
              return actions.some((a, i) => a !== e.message.actions[i])
                ? { ...e, message: { ...e.message, actions } }
                : e;
            });
            return changed ? next : current;
          });
        })
        .catch(() => {
          // The cards keep the state they have; a failed refresh says nothing.
        });
    },
    [client],
  );

  const reportReply = useCallback(
    async (messageId: string, note?: string) => {
      await client.ai.report({ messageId, ...(note === undefined ? {} : { note }) });
    },
    [client],
  );

  const send = useCallback(
    (text: string, retryId?: string) => {
      const message = text.trim();
      if (message === '' || pendingRef.current) return;
      const localId = retryId ?? `local-${String(++localCount.current)}`;
      lastRetry.current = { text: message, id: localId };
      // The words leave the box when they are sent, only if they came from the box.
      if (latest.current.draft.trim() === message) setDraft('');
      setEntries((current) =>
        retryId === undefined
          ? [
              ...current.filter((e) => !(e.local === 'failed' && e.message.content === message)),
              {
                local: 'sending',
                message: {
                  id: localId,
                  role: 'user',
                  content: message,
                  createdAt: new Date().toISOString(),
                  cards: [],
                  actions: [],
                  aiWritten: false,
                  clarify: false,
                  failed: false,
                },
              },
            ]
          : current.map((e) => (e.message.id === retryId ? { ...e, local: 'sending' } : e)),
      );
      setFailure(null);
      setNotice(null);
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        markFailed(localId, message);
        setFailure({
          title: 'Something went wrong',
          text: 'You are offline. Your message is kept; send it again when you are back online.',
          retry: true,
        });
        return;
      }
      pendingRef.current = true;
      setPending(true);
      const { conversationId } = latest.current;
      client.ai
        .chat({ message, ...(conversationId === null ? {} : { conversationId }) })
        .then(({ data }) => {
          if (data.notice !== null) {
            // Nothing was answered by the model: take the words back into the box.
            setEntries((current) => current.filter((e) => e.message.id !== localId));
            setDraft((current) => (current === '' ? message : current));
            setNotice(data.message.content);
            return;
          }
          setConversationId(data.conversationId);
          setDraft((current) => (current.trim() === message ? '' : current));
          const sent = data.userMessage;
          setEntries((current) => [
            ...current.map((e) => (e.message.id === localId ? { message: sent ?? e.message } : e)),
            { message: data.message },
          ]);
          if (data.conversationId !== null) refreshActions(data.conversationId);
        })
        .catch((error: unknown) => {
          markFailed(localId, message);
          const text = failureText(error);
          const retry = canRetry(error);
          setFailure({
            ...(retry ? { title: 'Something went wrong' } : {}),
            text,
            retry,
          });
        })
        .finally(() => {
          pendingRef.current = false;
          setPending(false);
          if (hasFinePointer()) input.current?.focus();
        });
    },
    [client, markFailed, refreshActions],
  );

  const replaceAction = useCallback((messageId: string, updated: AssistantAction) => {
    setEntries((current) =>
      current.map((e) =>
        e.message.id === messageId
          ? {
              ...e,
              message: {
                ...e.message,
                actions: e.message.actions.map((a) => (a.id === updated.id ? updated : a)),
              },
            }
          : e,
      ),
    );
  }, []);

  const focusInput = useCallback(() => {
    input.current?.focus();
  }, []);

  // The chat is wiped, an unsent draft is not.
  const reset = () => {
    setConversationId(null);
    setEntries([]);
    setFailure(null);
    setNotice(null);
    input.current?.focus();
  };

  const clear = () => {
    if (clearing.current) return;
    if (conversationId === null) {
      reset();
      return;
    }
    clearing.current = true;
    client.ai
      .deleteConversation(conversationId)
      .then(reset)
      .catch((error: unknown) => {
        // Already gone on the server is as good as deleted.
        if (isNotFound(error)) reset();
        else setFailure({ text: describeError(error).message, retry: false });
      })
      .finally(() => {
        clearing.current = false;
      });
  };

  // Turning it off deletes the chats on the server, so nothing of them stays on this page either.
  const turnOff = async () => {
    const consent = await client.ai.consent();
    await client.ai.setConsent({
      recommendations: consent.features.recommendations,
      assistant: false,
      policyVersion: consent.policy.version,
    });
    startId.current = null;
    setConversationId(null);
    setEntries([]);
    setFailure(null);
    setNotice(null);
    setRestoring(false);
    turnedOff.current = true;
    refresh();
  };

  const fillDraft = useCallback((text: string) => {
    setDraft(text);
    input.current?.focus();
  }, []);

  const sendDraft = useCallback(() => {
    send(latest.current.draft);
  }, [send]);

  if (access === 'loading') {
    return (
      <p role="status" aria-busy="true" className="text-mute">
        Loading…
      </p>
    );
  }

  if (access !== 'on') {
    return (
      <div className="grid max-w-[860px] gap-6">
        <h1
          ref={heading}
          tabIndex={-1}
          className="shelf-head__title focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Assistant
        </h1>
        {access === 'off' ? (
          <TurnOn />
        ) : (
          <Notice>
            The assistant is not set up on this server. Your shelf and “For you” picks still work.
          </Notice>
        )}
      </div>
    );
  }

  const empty = entries.length === 0 && !restoring && !pending && failure === null;

  return (
    <div className="assistant-screen mx-auto grid w-full max-w-[860px] min-w-0 gap-6">
      <header className="shelf-head">
        <div>
          <h1
            ref={heading}
            tabIndex={-1}
            className="shelf-head__title max-[879px]:text-[2.75rem]! focus-visible:outline-(--ring) focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            Assistant
          </h1>
        </div>
      </header>
      <div className="border-rule bg-paper flex w-full min-w-0 flex-col overflow-clip rounded-sm border">
        <ChatHeader
          busy={pending}
          canClear={entries.length > 0}
          onClear={clear}
          onTurnOff={turnOff}
        />
        <div
          ref={log}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Conversation"
          tabIndex={0}
          // On a phone the log takes the height left between the top bar (and banner) and the tab
          // bar (.assistant-screen in index.css).
          className="focus-visible:outline-(--ring) grid grid-cols-[minmax(0,1fr)] min-h-[160px] content-start gap-6 overflow-y-auto px-4 py-5 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:px-5 min-[880px]:h-[clamp(260px,calc(100dvh-520px),620px)] min-[880px]:min-h-[260px]"
        >
          {empty ? (
            <EmptyState onSend={send} onDraft={fillDraft} />
          ) : (
            <h2 className="sr-only">Conversation</h2>
          )}
          {entries.map(({ message, local }, index) => (
            <Row
              key={message.id}
              settled={index < entries.length - 1}
              message={message}
              local={local}
              language={language}
              onPick={send}
              onAnswered={focusInput}
              onReport={reportReply}
              onAction={replaceAction}
            />
          ))}
          {failure !== null && (
            <EntryFrame mine={false} time="">
              <ErrorCard
                text={failure.text}
                {...(failure.title === undefined ? {} : { title: failure.title })}
                {...(failure.retry
                  ? {
                      onRetry: () => {
                        const last = lastRetry.current;
                        if (last !== null) send(last.text, last.id);
                      },
                    }
                  : {})}
              />
            </EntryFrame>
          )}
          {pending && <TypingIndicator />}
        </div>
        {notice !== null && (
          <div className="px-4 pb-3 sm:px-5">
            <Notice>{notice}</Notice>
          </div>
        )}
        <PromptInput
          value={draft}
          onChange={setDraft}
          onSend={sendDraft}
          busy={pending}
          inputRef={input}
          inputId={inputId}
          {...(suggestion === undefined ? {} : { suggestion })}
        />
      </div>
    </div>
  );
}
