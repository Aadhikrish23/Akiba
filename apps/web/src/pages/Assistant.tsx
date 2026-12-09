import { ApiError } from '@akiba/api-client';
import type { AssistantAction, AssistantMessage, ConversationSummary } from '@akiba/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { PosterCard, PosterGrid } from '../components/PosterCard';
import { ProposalCard } from '../components/ProposalCard';
import { Button, Notice } from '../components/ui';
import { useAiAccess } from '../lib/aiAccess';
import { describeError } from '../lib/errors';
import { useHeadingFocus, usePageTitle } from '../lib/page';

const SUGGESTIONS = [
  'What should I watch tonight?',
  'Show my backlog',
  'How many shows have I completed?',
  'What airs next?',
] as const;

const MAX_LENGTH = 1000;
const DRAFT_KEY = 'akiba.assistant.draft';

/** What a failed turn says. The quota and offline cases get their own plain sentences. */
function failureText(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return error.code === 'AI_QUOTA_EXCEEDED'
      ? 'You have used today’s AI allowance. It starts again tomorrow. Your list and “For you” picks still work.'
      : 'Too many requests just now. Wait a moment and try again.';
  }
  return describeError(error).message;
}

/**
 * The assistant (FR-AI-011..024): a plain chat with no streaming, one reply per message. It can
 * look things up and prepare changes; a change only happens when its card's Confirm is pressed.
 */
export function AssistantPage() {
  usePageTitle('Assistant');
  const heading = useHeadingFocus<HTMLHeadingElement>();
  const { client } = useAuth();
  const { access } = useAiAccess();
  const location = useLocation();
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => {
    const state = location.state as { prompt?: unknown } | null;
    if (typeof state?.prompt === 'string') return state.prompt;
    try {
      return sessionStorage.getItem(DRAFT_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [past, setPast] = useState<ConversationSummary[]>([]);
  const [quota, setQuota] = useState<{ used: number; limit: number } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const pendingRef = useRef(false);

  const loadPast = useCallback(() => {
    client.ai
      .conversations()
      .then(setPast)
      .catch(() => {
        // The list of earlier chats is a convenience; the chat works without it.
      });
  }, [client]);

  const loadQuota = useCallback(() => {
    client.ai
      .status()
      .then((status) => {
        setQuota({ used: status.quota.used, limit: status.quota.limit });
      })
      .catch(() => {
        // The counter is a convenience; the chat works without it.
      });
  }, [client]);

  useEffect(() => {
    if (access === 'on') {
      loadPast();
      loadQuota();
    }
  }, [access, loadPast, loadQuota]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = log.current;
    if (el !== null && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight });
    }
  }, [messages, pending]);

  // An unsent message survives a reload; it is cleared once it is sent.
  useEffect(() => {
    try {
      if (draft === '') sessionStorage.removeItem(DRAFT_KEY);
      else sessionStorage.setItem(DRAFT_KEY, draft);
    } catch {
      // Storage can be blocked; the draft then lives only on the page.
    }
  }, [draft]);

  const send = (text: string) => {
    const message = text.trim();
    if (message === '' || pendingRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setFailure('You are offline. Your message is kept; send it again when you are back online.');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setFailure(null);
    setNotice(null);
    client.ai
      .chat({ message, ...(conversationId === null ? {} : { conversationId }) })
      .then(({ data }) => {
        if (data.notice !== null) {
          setNotice(data.message.content);
          return;
        }
        setConversationId(data.conversationId);
        setDraft('');
        setMessages((current) => [
          ...current,
          ...(data.userMessage === null ? [] : [data.userMessage]),
          data.message,
        ]);
        loadPast();
        loadQuota();
      })
      .catch((error: unknown) => {
        // The words stay in the box so nothing typed is lost.
        setFailure(failureText(error));
      })
      .finally(() => {
        pendingRef.current = false;
        setPending(false);
        input.current?.focus();
      });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(draft);
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter is a new line. Composition (Japanese input) must not send.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(draft);
    }
  };

  const replaceAction = (messageId: string, updated: AssistantAction) => {
    setMessages((current) =>
      current.map((m) =>
        m.id === messageId
          ? { ...m, actions: m.actions.map((a) => (a.id === updated.id ? updated : a)) }
          : m,
      ),
    );
  };

  const open = (id: string) => {
    setFailure(null);
    setNotice(null);
    client.ai
      .conversation(id)
      .then((conversation) => {
        setConversationId(conversation.id);
        setMessages(conversation.messages);
        input.current?.focus();
      })
      .catch((error: unknown) => {
        setFailure(describeError(error).message);
      });
  };

  const startNew = () => {
    setConversationId(null);
    setMessages([]);
    setFailure(null);
    setNotice(null);
    setDraft('');
    input.current?.focus();
  };

  const remove = (id: string) => {
    client.ai
      .deleteConversation(id)
      .then(() => {
        setConfirmingDelete(null);
        if (id === conversationId) startNew();
        loadPast();
      })
      .catch((error: unknown) => {
        setConfirmingDelete(null);
        setFailure(describeError(error).message);
      });
  };

  if (access === 'loading') {
    return (
      <p role="status" aria-busy="true" className="text-mute">
        Loading…
      </p>
    );
  }

  if (access !== 'on') {
    return (
      <div className="grid max-w-[60ch] gap-4">
        <h1
          ref={heading}
          tabIndex={-1}
          className="h-page focus-visible:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Assistant
        </h1>
        {access === 'off' ? (
          <Notice>
            The assistant is off. Nothing is sent anywhere until you turn it on.{' '}
            <Link to="/settings" className="underline underline-offset-4">
              Turn on AI features in Settings
            </Link>
            .
          </Notice>
        ) : (
          <Notice>
            The assistant is not set up on this server. Your list and “For you” picks still work.
          </Notice>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-[860px] gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1
          ref={heading}
          tabIndex={-1}
          className="h-page focus-visible:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Assistant
        </h1>
        {messages.length > 0 && (
          <Button variant="link" onClick={startNew}>
            New chat
          </Button>
        )}
      </header>
      <p className="text-mute max-w-[60ch] text-sm leading-relaxed">
        Ask about your list or what to watch. If you ask for a change, I prepare it and you press
        Confirm. Nothing changes by just typing “yes”.
      </p>

      <h2 className="sr-only">Conversation</h2>
      <div
        ref={log}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation"
        className="border-rule bg-raised/40 grid max-h-[min(58vh,560px)] min-h-[220px] content-start gap-4 overflow-y-auto rounded-sm border p-4"
      >
        {messages.length === 0 && !pending && (
          <section aria-label="Suggestions" className="grid gap-3">
            <p className="text-mute text-sm">Try one of these</p>
            <ul className="flex list-none flex-wrap gap-2 p-0">
              {SUGGESTIONS.map((text) => (
                <li key={text}>
                  <Button
                    onClick={() => {
                      send(text);
                    }}
                  >
                    {text}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            onAction={(updated) => {
              replaceAction(message.id, updated);
            }}
          />
        ))}
        {pending && (
          <p role="status" className="text-mute ai-rise flex items-center gap-2 text-sm">
            <span aria-hidden="true" className="ai-dots">
              <i />
              <i />
              <i />
            </span>
            Thinking…
          </p>
        )}
      </div>

      {notice !== null && <Notice>{notice}</Notice>}
      {failure !== null && <Notice tone="error">{failure}</Notice>}

      <form onSubmit={submit} className="grid gap-2">
        <label htmlFor={inputId} className="sr-only">
          Message
        </label>
        <textarea
          ref={input}
          id={inputId}
          value={draft}
          rows={2}
          maxLength={MAX_LENGTH}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={onKey}
          aria-describedby={`${inputId}-hint`}
          placeholder="Ask about your list or what to watch…"
          className="border-rule bg-raised text-ink focus-visible:border-accent placeholder:text-mute w-full resize-none rounded-sm border px-3 py-2.5 text-base transition-colors duration-150"
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p id={`${inputId}-hint`} className="text-mute text-xs">
            <span className="[@media(pointer:coarse)]:hidden">
              Enter sends, Shift+Enter starts a new line.{' '}
            </span>
            {quota !== null && (
              <span>
                Used today: {quota.used} of {quota.limit} AI requests.{' '}
              </span>
            )}
            {draft.length >= MAX_LENGTH * 0.8 && (
              <span aria-live="polite">
                {draft.length}/{MAX_LENGTH}
              </span>
            )}
          </p>
          <Button variant="primary" type="submit" busy={pending} disabled={draft.trim() === ''}>
            Send
          </Button>
        </div>
      </form>

      {past.length > 0 && (
        <section aria-labelledby="earlier-heading" className="border-rule grid gap-3 border-t pt-4">
          <h2 id="earlier-heading" className="h-section">
            Earlier chats
          </h2>
          <p className="text-mute text-sm">Chats are kept for 30 days, then removed.</p>
          <ul className="grid list-none gap-2 p-0">
            {past.map((conversation) => (
              <li key={conversation.id} className="flex flex-wrap items-center gap-3">
                <Button
                  variant="link"
                  onClick={() => {
                    open(conversation.id);
                  }}
                >
                  {conversation.title}
                </Button>
                {confirmingDelete === conversation.id ? (
                  <span className="flex items-center gap-3 text-sm">
                    Delete this chat?
                    <Button
                      onClick={() => {
                        remove(conversation.id);
                      }}
                    >
                      Yes, delete
                    </Button>
                    <Button
                      variant="link"
                      onClick={() => {
                        setConfirmingDelete(null);
                      }}
                    >
                      Keep it
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="link"
                    aria-label={`Delete chat ${conversation.title}`}
                    onClick={() => {
                      setConfirmingDelete(conversation.id);
                    }}
                  >
                    Delete
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MessageView({
  message,
  onAction,
}: {
  message: AssistantMessage;
  onAction: (action: AssistantAction) => void;
}) {
  const mine = message.role === 'user';
  return (
    <article
      aria-label={mine ? 'You said' : 'Assistant said'}
      className={`ai-rise grid gap-3 ${mine ? 'justify-items-end' : ''}`}
    >
      <p
        className={`max-w-[65ch] rounded-sm border px-4 py-3 text-base leading-relaxed whitespace-pre-line ${
          mine ? 'border-accent/60 bg-raised' : 'border-rule bg-paper border-l-accent border-l-2'
        }`}
      >
        {message.content}
      </p>
      {!mine && message.aiWritten && (
        <p className="text-mute text-xs">Written by the AI assistant.</p>
      )}
      {message.cards.length > 0 && (
        <PosterGrid label="Titles mentioned">
          {message.cards.map((card) => (
            <li key={card.id}>
              <PosterCard title={card} />
            </li>
          ))}
        </PosterGrid>
      )}
      {message.actions.map((action) => (
        <ProposalCard key={action.id} action={action} onChange={onAction} />
      ))}
    </article>
  );
}
