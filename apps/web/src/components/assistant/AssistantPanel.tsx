import type { AssistantAction, AssistantMessage } from '@akiba/shared';
import { memo, useEffect, useId, useRef, useState } from 'react';
import { useLocation } from '../../lib/router';
import { useAiAccess } from '../../lib/aiAccess';
import { Notice } from '../ui';
import { ChatHeader } from './ChatHeader';
import { EmptyState } from './EmptyState';
import { ErrorCard } from './ErrorCard';
import { EntryFrame, LogEntry } from './LogEntry';
import { PromptInput } from './PromptInput';
import { TurnOn } from './TurnOn';
import { TypingIndicator } from './TypingIndicator';
import { hasFinePointer, useAssistant, type Entry } from './AssistantProvider';

/** The slide takes this long; the panel stays mounted that long after it is closed. */
const SLIDE_MS = 240;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** The page's own name from the document title ("Frieren · Akiba" -> "Frieren"), kept up to date. */
function useDocumentName(): string {
  const read = () => document.title.replace(/\s·\sAkiba$/, '');
  const [name, setName] = useState(read);
  useEffect(() => {
    const el = document.querySelector('title');
    if (el === null) return undefined;
    const update = () => {
      setName(read());
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, []);
  return name;
}

const ROUTE_NAMES: Record<string, string> = {
  '/': 'Home',
  '/shelf': 'Shelf',
  '/on-air': 'On air',
  '/settings': 'Settings',
};

/** What the panel says it sits over: the page's name, a show's title on its own page, else "this page". */
function usePageName(): string {
  const { pathname } = useLocation();
  const documentName = useDocumentName();
  const known = ROUTE_NAMES[pathname];
  if (known !== undefined) return known;
  if (/^\/(title|franchise|studio|character)\//.test(pathname)) {
    // Until the page has loaded, its title is only the word "Title" (or "Studio", "Character").
    return documentName === '' || /^(Title|Studio|Character|Franchise)$/.test(documentName)
      ? 'this page'
      : documentName;
  }
  return 'this page';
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

/** The chat itself: the log, the notice and the message box. Needs the assistant to be on. */
function Chat() {
  const a = useAssistant();
  const inputId = useId();
  const log = useRef<HTMLDivElement>(null);
  const { entries, pending, failure } = a;
  const hasFailure = failure !== null;
  const lastIsReply = entries.length > 0 && entries[entries.length - 1]?.message.role !== 'user';

  // Keep the newest message in view: when one is added or the wait starts or ends, not when a card
  // inside an old message only changes its state. A short log has nothing to scroll, so it stays
  // at its top (the intro is shown whole); once it outgrows the panel it follows the end.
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

  const empty = entries.length === 0 && !a.restoring && !pending && failure === null;

  return (
    <>
      <div
        ref={log}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation"
        tabIndex={0}
        className="assistant-log focus-visible:outline-(--ring) grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-6 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-5 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:px-5"
      >
        {empty ? (
          <EmptyState onSend={a.send} onDraft={a.fillDraft} />
        ) : (
          <h3 className="sr-only">Conversation</h3>
        )}
        {entries.map(({ message, local }, index) => (
          <Row
            key={message.id}
            settled={index < entries.length - 1}
            message={message}
            local={local}
            language={a.language}
            onPick={a.send}
            onAnswered={a.focusInput}
            onReport={a.reportReply}
            onAction={a.replaceAction}
          />
        ))}
        {failure !== null && (
          <EntryFrame mine={false} time="">
            <ErrorCard
              text={failure.text}
              {...(failure.title === undefined ? {} : { title: failure.title })}
              {...(failure.retry ? { onRetry: a.retryLast } : {})}
            />
          </EntryFrame>
        )}
        {pending && <TypingIndicator />}
      </div>
      {a.notice !== null && (
        <div className="px-4 pb-3 sm:px-5">
          <Notice>{a.notice}</Notice>
        </div>
      )}
      <PromptInput
        value={a.draft}
        onChange={a.setDraft}
        onSend={a.sendDraft}
        busy={pending}
        inputRef={a.inputRef}
        inputId={inputId}
        {...(a.suggestion === undefined ? {} : { suggestion: a.suggestion })}
      />
    </>
  );
}

/**
 * The assistant as a panel on the right, over whatever page the user is on (a complementary
 * landmark, not a dialog: nothing traps focus and the page behind keeps working). Below 900 px it is
 * a full-screen sheet. Escape and the Close button close it and the keyboard goes back to the Ask
 * button. The chat lives in the provider, so closing the panel or changing page keeps it.
 */
export function AssistantPanel() {
  const a = useAssistant();
  const { access } = useAiAccess();
  const pageName = usePageName();
  const panel = useRef<HTMLElement>(null);
  const { open, closePanel, askButton, inputRef } = a;
  // Kept on screen for the slide out; a user who wants no motion gets none.
  const [lingering, setLingering] = useState(false);
  const shown = open || lingering;

  useEffect(() => {
    if (open) {
      setLingering(true);
      return undefined;
    }
    if (!lingering) return undefined;
    const timer = window.setTimeout(
      () => {
        setLingering(false);
      },
      prefersReducedMotion() ? 0 : SLIDE_MS,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, lingering]);

  // Opening puts the keyboard in the message box (or on the panel when there is no box yet, or on a
  // phone where focusing the box would raise the keyboard). It checks once more a moment later:
  // an arrival from the old /assistant address moves to Home, whose heading takes the focus too.
  useEffect(() => {
    if (!open) return undefined;
    const focusIn = (): void => {
      const el = panel.current;
      if (el === null) return;
      const active = document.activeElement;
      const free =
        active === null ||
        active === document.body ||
        el.contains(active) ||
        active === askButton.current;
      if (!free) return;
      const box = inputRef.current;
      if (box !== null && hasFinePointer()) box.focus({ preventScroll: true });
      else el.focus({ preventScroll: true });
    };
    focusIn();
    const later = window.setTimeout(() => {
      const active = document.activeElement;
      if (active === document.body || active?.tagName === 'H1') focusIn();
    }, 120);
    return () => {
      window.clearTimeout(later);
    };
  }, [open, access, askButton, inputRef]);

  // Closing hands the keyboard back to the Ask button, if it was in the panel (or nowhere).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      if (active === null || active === document.body || panel.current?.contains(active)) {
        askButton.current?.focus({ preventScroll: true });
      }
    }
    wasOpen.current = open;
  }, [open, askButton]);

  // Escape closes it, from the panel or from the page behind, unless something else on the page
  // (the search, a menu) is open and means that Escape for itself.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const inside = panel.current?.contains(event.target as Node) === true;
      const active = document.activeElement;
      if (!inside && active !== null && active !== document.body) return;
      if (!inside && document.querySelector('[role="dialog"]') !== null) return;
      closePanel();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open, closePanel]);

  if (!shown) return null;

  const on = access === 'on';
  return (
    <aside
      ref={panel}
      id="assistant-panel"
      aria-label="Assistant"
      tabIndex={-1}
      data-state={open ? 'open' : 'closing'}
      className="assistant-panel bg-paper border-rule flex min-w-0 flex-col overflow-clip"
    >
      <ChatHeader
        context={pageName}
        busy={a.pending}
        canClear={a.entries.length > 0}
        showClear={on}
        onClear={a.clear}
        onClose={closePanel}
        docked={a.docked}
        onToggleDock={a.toggleDock}
      />
      {access === 'loading' && (
        <p role="status" aria-busy="true" className="text-mute px-4 py-5 sm:px-5">
          Loading…
        </p>
      )}
      {access === 'off' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5">
          <TurnOn />
        </div>
      )}
      {access === 'unavailable' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5">
          <Notice>
            The assistant is not set up on this server. Your shelf and “For you” picks still work.
          </Notice>
        </div>
      )}
      {on && <Chat />}
    </aside>
  );
}
