import { ApiError, NetworkError } from '@akiba/api-client';
import type { AssistantAction, AssistantMessage } from '@akiba/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useAiAccess } from '../../lib/aiAccess';
import { describeError } from '../../lib/errors';
import type { LogEntry } from './LogEntry';

type TitleLanguage = NonNullable<Parameters<typeof LogEntry>[0]['language']>;

const DRAFT_KEY = 'akiba.assistant.draft';
const CONVERSATION_KEY = 'akiba.assistant.conversation';
const DOCK_KEY = 'akiba.assistant.docked';

function readStored(key: string, area: 'session' | 'local' = 'session'): string | null {
  try {
    return (area === 'local' ? localStorage : sessionStorage).getItem(key);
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

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** A phone keyboard pops up on focus; only a mouse-and-keyboard device gets the box refocused. */
export function hasFinePointer(): boolean {
  if (typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(pointer: coarse)').matches;
}

export interface Failure {
  title?: string;
  text: string;
  retry: boolean;
}

/** One line of the log. A local one is a message of yours the server has not answered yet. */
export interface Entry {
  message: AssistantMessage;
  local?: 'sending' | 'failed';
}

export interface AssistantApi {
  /** Is the side panel showing. */
  readonly open: boolean;
  /** Open the panel. `prompt` is a question to show as the box's hint (Home and Shelf). */
  readonly openPanel: (options?: { prompt?: string }) => void;
  readonly closePanel: () => void;
  /** Pinned beside the page (wide screens only): the page gets room instead of being covered. */
  readonly docked: boolean;
  readonly toggleDock: () => void;
  /** The Ask button, so closing the panel can hand the keyboard back to it. */
  readonly askButton: RefObject<HTMLButtonElement | null>;
  /** A question to show as the box's hint, set when the Ask button opens the panel on Home or Shelf. */
  readonly suggestion: string | undefined;
  readonly language: TitleLanguage;
  readonly entries: readonly Entry[];
  readonly restoring: boolean;
  readonly pending: boolean;
  readonly failure: Failure | null;
  readonly notice: string | null;
  readonly draft: string;
  readonly setDraft: (draft: string) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly send: (text: string, retryId?: string) => void;
  readonly sendDraft: () => void;
  readonly retryLast: () => void;
  readonly clear: () => void;
  readonly fillDraft: (text: string) => void;
  readonly focusInput: () => void;
  readonly replaceAction: (messageId: string, action: AssistantAction) => void;
  readonly reportReply: (messageId: string, note?: string) => Promise<void>;
}

const AssistantContext = createContext<AssistantApi | null>(null);

export function useAssistant(): AssistantApi {
  const value = useContext(AssistantContext);
  if (value === null) throw new Error('useAssistant needs an AssistantProvider');
  return value;
}

/**
 * The assistant's whole state, kept above the page outlet: the panel, the chat (entries, draft,
 * pending request) and the restore from the server. Closing the panel or moving to another page
 * unmounts nothing here, so the conversation is still there when the panel is opened again. Only the
 * conversation's id is kept in session storage; the messages come back from the server on a reload.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const { client, profile } = useAuth();
  const { access } = useAiAccess();
  const language = profile?.titleLanguage ?? 'romaji';
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [suggestion, setSuggestion] = useState<string | undefined>(undefined);
  const [docked, setDocked] = useState(() => readStored(DOCK_KEY, 'local') === '1');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(() =>
    readStored(CONVERSATION_KEY),
  );
  const [restoring, setRestoring] = useState(() => readStored(CONVERSATION_KEY) !== null);
  const [draft, setDraft] = useState(() => readStored(DRAFT_KEY) ?? '');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const lastRetry = useRef<{ text: string; id: string } | null>(null);
  const localCount = useRef(0);
  const clearing = useRef(false);
  const startId = useRef(conversationId);
  const latest = useRef({ draft, conversationId });
  latest.current = { draft, conversationId };

  const openPanel = useCallback((options?: { prompt?: string }) => {
    setSuggestion(options?.prompt);
    setOpened(true);
    setOpen(true);
  }, []);
  const closePanel = useCallback(() => {
    setOpen(false);
  }, []);
  const toggleDock = useCallback(() => {
    setDocked((value) => {
      try {
        localStorage.setItem(DOCK_KEY, value ? '0' : '1');
      } catch {
        // Storage can be blocked; the choice then lasts until the page is closed.
      }
      return !value;
    });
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

  // Read the saved chat back the first time the panel is opened (not on every page load).
  useEffect(() => {
    const id = startId.current;
    if (access !== 'on' || !opened || id === null) return;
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
  }, [access, opened, client]);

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
  const reset = useCallback(() => {
    setConversationId(null);
    setEntries([]);
    setFailure(null);
    setNotice(null);
    input.current?.focus();
  }, []);

  const clear = useCallback(() => {
    if (clearing.current) return;
    const id = latest.current.conversationId;
    if (id === null) {
      reset();
      return;
    }
    clearing.current = true;
    client.ai
      .deleteConversation(id)
      .then(reset)
      .catch((error: unknown) => {
        // Already gone on the server is as good as deleted.
        if (isNotFound(error)) reset();
        else setFailure({ text: describeError(error).message, retry: false });
      })
      .finally(() => {
        clearing.current = false;
      });
  }, [client, reset]);

  const fillDraft = useCallback((text: string) => {
    setDraft(text);
    input.current?.focus();
  }, []);

  const sendDraft = useCallback(() => {
    send(latest.current.draft);
  }, [send]);

  const retryLast = useCallback(() => {
    const last = lastRetry.current;
    if (last !== null) send(last.text, last.id);
  }, [send]);

  const value = useMemo<AssistantApi>(
    () => ({
      open,
      openPanel,
      closePanel,
      docked,
      toggleDock,
      askButton,
      suggestion,
      language,
      entries,
      restoring,
      pending,
      failure,
      notice,
      draft,
      setDraft,
      inputRef: input,
      send,
      sendDraft,
      retryLast,
      clear,
      fillDraft,
      focusInput,
      replaceAction,
      reportReply,
    }),
    [
      open,
      openPanel,
      closePanel,
      docked,
      toggleDock,
      suggestion,
      language,
      entries,
      restoring,
      pending,
      failure,
      notice,
      draft,
      send,
      sendDraft,
      retryLast,
      clear,
      fillDraft,
      focusInput,
      replaceAction,
      reportReply,
    ],
  );

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}
