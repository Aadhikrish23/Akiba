import { Link } from 'react-router';
import { useAiAccess } from '../lib/aiAccess';

/**
 * The way into the assistant from a page. With it on, a button; with AI available but not turned
 * on, a quiet link to the switch in Settings; with no AI on this server (or while that is not
 * known yet), nothing at all.
 */
export function AskAssistant({ prompt }: { prompt?: string }) {
  const { access } = useAiAccess();
  if (access === 'on') {
    return (
      <Link
        to="/assistant"
        state={prompt === undefined ? undefined : { prompt }}
        className="border-ink text-ink inline-flex h-11 items-center rounded-sm border px-5 text-base font-medium"
      >
        Ask the assistant
      </Link>
    );
  }
  if (access === 'off') {
    return (
      <Link to="/settings" className="text-mute text-sm underline underline-offset-4">
        Turn on AI features
      </Link>
    );
  }
  return null;
}
