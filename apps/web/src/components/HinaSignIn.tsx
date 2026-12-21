import { useEffect, useState } from 'react';
import { apiBaseUrl } from '../lib/api';
import { useLocation } from '../lib/router';
import { Notice } from './ui';

/** Hina asks the browser to come back with `?hina=failed` or `?hina=cancelled` when the sign-in did not finish. */
export function HinaSignInNotice() {
  const outcome = new URLSearchParams(useLocation().search).get('hina');
  if (outcome === 'cancelled') return <Notice tone="info">Sign in with Hina was cancelled.</Notice>;
  if (outcome === 'failed') {
    return (
      <Notice tone="error">Sign in with Hina did not work. Try again, or use your password.</Notice>
    );
  }
  return null;
}

/**
 * "Sign in with Hina" beside the password form. Shown only when this Akiba is set up for it (the API says so), and
 * never inside Hina itself, where the person is already signed in.
 */
export function HinaSignInButton() {
  const [enabled, setEnabled] = useState(false);
  const base = apiBaseUrl();

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${base}/auth/hina/status`, { signal: controller.signal })
      .then((response) =>
        response.ok ? (response.json() as Promise<{ enabled?: unknown }>) : null,
      )
      .then((body) => {
        setEnabled(body?.enabled === true);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [base]);

  if (!enabled) return null;
  return (
    <div className="grid gap-3 border-t border-current/15 pt-5">
      <a
        href={`${base}/auth/hina/start`}
        className="inline-flex min-h-11 items-center justify-center rounded-full border border-current/30 px-5 text-sm font-medium"
      >
        Sign in with Hina
      </a>
    </div>
  );
}
