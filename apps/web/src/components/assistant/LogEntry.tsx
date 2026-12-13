import type { AssistantAction, AssistantMessage } from '@akiba/shared';
import type { ReactNode } from 'react';
import { PosterCard, PosterGrid } from '../PosterCard';
import { ProposalCard } from '../ProposalCard';
import { ClarifyCard } from './ClarifyCard';
import { ReportButton } from './ReportButton';

/** The left rule, the YOU / ASSISTANT label and the time: the frame every log line shares. */
export function EntryFrame({
  mine,
  time,
  note,
  children,
}: {
  mine: boolean;
  time: string;
  /** "sending…" or "not sent" next to the time, for a message the server has not confirmed. */
  note?: string;
  children: ReactNode;
}) {
  return (
    <article
      aria-label={mine ? 'You said' : 'Assistant said'}
      className={`ai-rise grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-l-2 pl-4 ${mine ? 'border-accent' : 'border-rule'}`}
    >
      <div className="flex items-baseline gap-3">
        <span
          className={`text-xs font-extrabold tracking-[0.16em] uppercase ${
            mine ? 'text-accent' : 'text-mute'
          }`}
        >
          {mine ? 'You' : 'Assistant'}
        </span>
        {time !== '' && <span className="text-mute text-xs">{time}</span>}
        {note !== undefined && <span className="text-mute text-xs italic">{note}</span>}
      </div>
      {children}
    </article>
  );
}

/** One message in the log, with its title cards and change proposals. */
export function LogEntry({
  message,
  time,
  onAction,
  onPick,
  onAnswered,
  settled = false,
  onReport,
  language,
  note,
  children,
}: {
  message: AssistantMessage;
  time: string;
  onAction: (action: AssistantAction) => void;
  /** A choice made on a "which one?" card: the title's name, sent as the next message. */
  onPick?: (name: string) => void;
  /** Confirm or Cancel on a proposal went through. */
  onAnswered?: () => void;
  /** A later message exists, so a "which one?" here can no longer be answered. */
  settled?: boolean;
  /** Send this answer for review (only answers can be reported). */
  onReport?: (messageId: string, note?: string) => Promise<void>;
  note?: string;
  language?: Parameters<typeof ClarifyCard>[0]['language'];
  /** An extra area under the text for cards that replace the poster grid. */
  children?: ReactNode;
}) {
  const mine = message.role === 'user';
  // One tied title is not a choice: it shows as a normal poster.
  const showClarify = message.clarify && message.cards.length > 1;
  return (
    <EntryFrame mine={mine} time={time} {...(note === undefined ? {} : { note })}>
      <p className="max-w-[65ch] text-base leading-relaxed break-words whitespace-pre-line">
        {message.content}
      </p>
      {children}
      {showClarify && onPick !== undefined && (
        <ClarifyCard
          cards={message.cards}
          language={language ?? 'romaji'}
          onPick={onPick}
          settled={settled}
        />
      )}
      {message.cards.length > 0 && !(showClarify && onPick !== undefined) && (
        <div className="ai-cards min-w-0">
          <PosterGrid label="Titles mentioned">
            {message.cards.map((card) => (
              <li key={card.id}>
                <PosterCard title={card} />
              </li>
            ))}
          </PosterGrid>
        </div>
      )}
      {!mine && note === undefined && onReport !== undefined && message.content !== '' && (
        <ReportButton failed={message.failed} onReport={(text) => onReport(message.id, text)} />
      )}
      {message.actions.map((action) => (
        <ProposalCard
          key={action.id}
          action={action}
          onChange={onAction}
          {...(onAnswered === undefined ? {} : { onAnswered })}
        />
      ))}
    </EntryFrame>
  );
}
