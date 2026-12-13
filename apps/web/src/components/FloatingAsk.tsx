import { Link, useLocation } from 'react-router';
import { useAiAccess } from '../lib/aiAccess';

/** The question the assistant opens with on the pages where one makes sense (Home, Discover). */
export const SUGGESTED_PROMPT = 'What should I watch tonight?';

const SUGGESTS_A_QUESTION: readonly string[] = ['/', '/discover'];

/**
 * The way into the assistant from every signed-in page: a round button fixed to the bottom-right
 * corner. Shown only when the assistant is on (AI configured and turned on in Settings), and not
 * on the assistant's own page. On a phone it sits above the tab bar so it never covers it.
 * Home and Discover open the assistant with a question ready; elsewhere it opens empty.
 */
export function FloatingAsk() {
  const { access } = useAiAccess();
  const { pathname } = useLocation();
  if (access !== 'on' || pathname === '/assistant' || pathname.startsWith('/assistant/')) {
    return null;
  }
  return (
    <Link
      to="/assistant"
      state={SUGGESTS_A_QUESTION.includes(pathname) ? { prompt: SUGGESTED_PROMPT } : undefined}
      aria-label="Ask the assistant"
      data-floating-ask=""
      className="ai-fab bg-accent text-on-accent fixed right-4 bottom-[calc(88px+env(safe-area-inset-bottom))] z-40 inline-flex size-12 items-center justify-center gap-2 rounded-full text-base min-[880px]:size-auto min-[880px]:pr-5 min-[880px]:pl-4 font-bold shadow-[0_16px_28px_-8px_rgb(0_0_0/0.55)] min-[880px]:right-8 min-[880px]:bottom-8 min-[880px]:min-h-[52px]"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-[22px] shrink-0 fill-none stroke-current"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
        <path d="M8.5 9.5h7M8.5 12.5h4" />
      </svg>
      <span className="sr-only min-[880px]:not-sr-only">Ask</span>
    </Link>
  );
}
