import { ApiError } from '@akiba/api-client';
import type { AiConsent } from '@akiba/shared';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useAiAccess } from '../../lib/aiAccess';
import { describeError } from '../../lib/errors';
import { Button, Notice } from '../ui';

/**
 * The assistant is off until the user turns it on (FR-AI-006..009). It is turned on here, for the
 * policy text the API serves, so what was read and what is stored cannot drift apart.
 */
export function TurnOn() {
  const { client } = useAuth();
  const { refresh } = useAiAccess();
  const [consent, setConsent] = useState<AiConsent | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => {
    client.ai
      .consent()
      .then(setConsent)
      .catch((error: unknown) => {
        setProblem(describeError(error).message);
      });
  }, [client]);

  useEffect(() => {
    load();
  }, [load]);

  const turnOn = () => {
    if (consent === null) return;
    setBusy(true);
    setProblem(null);
    client.ai
      .setConsent({
        recommendations: consent.features.recommendations,
        assistant: true,
        policyVersion: consent.policy.version,
      })
      .then(() => {
        refresh();
      })
      .catch((error: unknown) => {
        setBusy(false);
        if (error instanceof ApiError && error.code === 'AI_POLICY_OUTDATED') {
          load();
          setProblem('What the AI sees has changed. Read it again, then turn it on.');
        } else setProblem(describeError(error).message);
      });
  };

  return (
    <div className="grid max-w-[60ch] justify-items-start gap-4">
      <p>The assistant is off. Nothing is sent anywhere until you turn it on.</p>
      {problem !== null && <Notice tone="error">{problem}</Notice>}
      {consent === null && problem !== null ? (
        <Button onClick={load}>Try again</Button>
      ) : (
        <Button variant="primary" busy={busy || consent === null} onClick={turnOn}>
          Turn on assistant
        </Button>
      )}
      {consent !== null && (
        <details className="text-sm">
          <summary className="text-mute hover:text-ink focus-visible:outline-(--ring) inline-flex min-h-11 cursor-pointer items-center underline underline-offset-4 focus-visible:outline-2">
            What the AI sees
          </summary>
          <ul className="mt-2 grid list-disc gap-2 pl-5">
            {consent.policy.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
