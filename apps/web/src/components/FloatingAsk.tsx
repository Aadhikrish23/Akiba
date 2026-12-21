import { useEffect, useState } from 'react';
import { useLocation } from '../lib/router';
import { useAiAccess } from '../lib/aiAccess';
import { useAssistant } from './assistant/AssistantProvider';

/** The question the assistant opens with on the pages where one makes sense (Home, Shelf). */
export const SUGGESTED_PROMPT = 'What should I watch tonight?';

const SUGGESTS_A_QUESTION: readonly string[] = ['/', '/shelf'];

/** True while the page is being scrolled down (and not near its top or end); false once it stops. */
function useScrolledAway(): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      const now = window.scrollY;
      const nearTop = now < 160;
      const nearEnd = window.innerHeight + now >= document.documentElement.scrollHeight - 160;
      setAway(now > last + 2 && !nearTop && !nearEnd);
      last = now;
      clearTimeout(timer);
      timer = setTimeout(() => {
        setAway(false);
      }, 1200);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      clearTimeout(timer);
    };
  }, []);
  return away;
}

/**
 * The way into the assistant from every signed-in page: a round button fixed to the bottom-right
 * corner that opens the assistant panel over the page. Shown whenever this server has an assistant,
 * on or off (the panel is where it is turned on). While the panel is open the button steps out of
 * the way (and gets the keyboard back when the panel closes). On a phone it sits above the tab bar
 * so it never covers it. Home and the Shelf open the assistant with a question ready; elsewhere it
 * opens empty.
 */
export function FloatingAsk() {
  const { access } = useAiAccess();
  const { pathname } = useLocation();
  const assistant = useAssistant();
  const away = useScrolledAway();
  if (access !== 'on' && access !== 'off') return null;
  const { open } = assistant;
  return (
    <button
      ref={assistant.askButton}
      type="button"
      onClick={() => {
        if (open) assistant.focusInput();
        else
          assistant.openPanel(
            SUGGESTS_A_QUESTION.includes(pathname) ? { prompt: SUGGESTED_PROMPT } : {},
          );
      }}
      aria-label="Ask the assistant"
      aria-expanded={open}
      aria-controls="assistant-panel"
      data-floating-ask=""
      data-away={away ? 'true' : undefined}
      data-open={open ? 'true' : undefined}
      className="ai-fab bg-accent text-on-accent fixed right-4 bottom-[calc(80px+env(safe-area-inset-bottom))] z-40 inline-flex size-11 items-center justify-center gap-2 rounded-full text-base min-[880px]:size-auto min-[880px]:pr-5 min-[880px]:pl-4 font-bold shadow-[0_16px_28px_-8px_rgb(0_0_0/0.55)] min-[880px]:right-8 min-[880px]:bottom-8 min-[880px]:min-h-[52px]"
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
    </button>
  );
}
