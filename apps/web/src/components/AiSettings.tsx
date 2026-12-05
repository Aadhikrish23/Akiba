import { ApiError } from '@akiba/api-client';
import type { AiConsent, AiStatus } from '@akiba/shared';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useAiAccess } from '../lib/aiAccess';
import { describeError } from '../lib/errors';
import { Button, Notice } from './ui';

type Loaded =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | {
      readonly phase: 'ready';
      readonly consent: AiConsent;
      readonly status: AiStatus | null;
    };

/**
 * Settings, "AI features" (FR-AI-006..009): off until the user turns it on, with the plain-language
 * policy text served by the API (so what is shown is what the stored consent version refers to).
 * The picks on Discover work without any of this; the switch only lets a model write the reasons.
 */
export function AiSection() {
  const { client } = useAuth();
  const { refresh } = useAiAccess();
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );

  const load = useCallback(() => {
    setLoaded({ phase: 'loading' });
    Promise.all([client.ai.consent(), client.ai.status().catch(() => null)])
      .then(([consent, status]) => {
        setLoaded({ phase: 'ready', consent, status });
      })
      .catch((error: unknown) => {
        setLoaded({ phase: 'error', message: describeError(error).message });
      });
  }, [client]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = (feature: 'recommendations' | 'assistant', enabled: boolean) => {
    if (loaded.phase !== 'ready') return;
    const { consent } = loaded;
    setFeedback(null);
    setBusy(true);
    // The switch answers at once; it goes back if the save fails.
    setLoaded({
      ...loaded,
      consent: { ...consent, features: { ...consent.features, [feature]: enabled } },
    });
    client.ai
      .setConsent({
        recommendations: feature === 'recommendations' ? enabled : consent.features.recommendations,
        assistant: feature === 'assistant' ? enabled : consent.features.assistant,
        policyVersion: consent.policy.version,
      })
      .then((saved) => {
        setLoaded((current) =>
          current.phase === 'ready' ? { ...current, consent: saved } : current,
        );
        refresh();
        setFeedback({
          tone: 'success',
          text:
            feature === 'assistant'
              ? enabled
                ? 'Saved. The assistant is on.'
                : 'Saved. The assistant is off and your chats were deleted.'
              : enabled
                ? 'Saved. AI-written reasons are on.'
                : 'Saved. AI is off and the AI-written text saved for you was deleted.',
        });
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'AI_POLICY_OUTDATED') {
          load();
          setFeedback({
            tone: 'error',
            text: 'The text below changed while this page was open. Read it again, then choose.',
          });
        } else {
          setLoaded((current) => (current.phase === 'ready' ? { ...current, consent } : current));
          setFeedback({ tone: 'error', text: describeError(error).message });
        }
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <section aria-labelledby="ai-heading" className="border-rule grid gap-4 border-t pt-6">
      <h2 id="ai-heading" className="font-serif text-xl font-semibold">
        AI features
      </h2>

      {loaded.phase === 'loading' && (
        <p role="status" aria-busy="true" className="text-mute">
          Loading…
        </p>
      )}

      {loaded.phase === 'error' && (
        <div className="grid max-w-prose gap-3">
          <Notice tone="error">{loaded.message}</Notice>
          <div>
            <Button onClick={load}>Try again</Button>
          </div>
        </div>
      )}

      {loaded.phase === 'ready' && (
        <>
          <p className="max-w-prose">
            The “For you” picks on Discover are made from your own list and need nothing here. These
            switches are only for letting an AI model write the short reason under each pick, and
            for the assistant chat. Both are off until you turn them on.
          </p>
          {feedback !== null && <Notice tone={feedback.tone}>{feedback.text}</Notice>}
          {!loaded.consent.available && (
            <p className="text-mute max-w-prose">
              AI features are not set up on this server, so there is nothing to turn on here.
            </p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={loaded.consent.features.recommendations}
              disabled={!loaded.consent.available || busy}
              onChange={(event) => {
                toggle('recommendations', event.target.checked);
              }}
              className="mt-1"
            />
            <span>
              Let an AI model write the reasons for my picks
              <span className="text-mute block text-sm">
                Applies to the “For you” picks. You can turn it off at any time.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={loaded.consent.features.assistant}
              disabled={!loaded.consent.available || busy}
              onChange={(event) => {
                toggle('assistant', event.target.checked);
              }}
              className="mt-1"
            />
            <span>
              Turn on the assistant
              <span className="text-mute block text-sm">
                A chat that answers questions about your list and prepares changes for you to
                confirm. Turning it off deletes your chats.
              </span>
            </span>
          </label>
          <div className="grid max-w-prose gap-2">
            <h3 className="text-base font-semibold">What this means</h3>
            <ul className="grid list-disc gap-2 pl-5 text-sm">
              {loaded.consent.policy.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          {loaded.status !== null && loaded.consent.available && (
            <p className="text-mute text-sm">
              Used today: {loaded.status.quota.used} of {loaded.status.quota.limit} AI requests. The
              count starts again at 00:00 UTC.
            </p>
          )}
        </>
      )}
    </section>
  );
}
