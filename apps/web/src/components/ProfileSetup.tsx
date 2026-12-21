import { TITLE_LANGUAGES, type TitleLanguage } from '@akiba/shared';
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { browserZone } from '../lib/schedule';
import { zoneOptions } from '../lib/zones';
import { Button, Notice } from './ui';

const ASKED_KEY = 'akiba.profile.asked';

const LANGUAGE_NAMES: Record<TitleLanguage, string> = {
  romaji: 'Romaji',
  english: 'English',
  native: 'Japanese',
};

function wasAsked(): boolean {
  try {
    return window.localStorage.getItem(ASKED_KEY) === 'yes';
  } catch {
    return false;
  }
}

function markAsked(): void {
  try {
    window.localStorage.setItem(ASKED_KEY, 'yes');
  } catch {
    // Storage can be blocked: the question then comes back next time, which is harmless.
  }
}

/** A Japanese browser most likely wants Japanese titles; everyone else keeps what the account has. */
function languageFromBrowser(current: TitleLanguage): TitleLanguage {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('ja')
    ? 'native'
    : current;
}

/**
 * Inside Hina the host passes no profile, so a new account starts on UTC and romaji. Asks once for the time zone
 * and the title language, with the browser's answer filled in; Settings keeps both afterwards.
 */
export function ProfileSetup() {
  const { profile, updateProfile } = useAuth();
  const [hidden, setHidden] = useState(wasAsked);
  const [zone, setZone] = useState<string | null>(null);
  const [language, setLanguage] = useState<TitleLanguage | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (hidden || profile === null) return null;

  const savedZone = profile.timeZone === 'UTC' ? browserZone() : profile.timeZone;
  const chosenZone = zone ?? savedZone;
  const chosenLanguage = language ?? languageFromBrowser(profile.titleLanguage);

  const save = () => {
    setBusy(true);
    setFailed(false);
    updateProfile({ timeZone: chosenZone, titleLanguage: chosenLanguage })
      .then(() => {
        markAsked();
        setHidden(true);
      })
      .catch(() => {
        setFailed(true);
        setBusy(false);
      });
  };
  const later = () => {
    markAsked();
    setHidden(true);
  };

  return (
    <div className="mb-6">
      <Notice tone={failed ? 'error' : 'info'}>
        <p className="font-medium">Two quick choices for Akiba</p>
        <p className="text-mute mt-1">
          Your time zone sets when episodes air for you. You can change both later in Settings.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1">
            <span>Time zone</span>
            <select
              className="ui-field"
              value={chosenZone}
              onChange={(event) => {
                setZone(event.target.value);
              }}
            >
              {zoneOptions(chosenZone).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span>Show titles in</span>
            <select
              className="ui-field"
              value={chosenLanguage}
              onChange={(event) => {
                setLanguage(event.target.value as TitleLanguage);
              }}
            >
              {TITLE_LANGUAGES.map((value) => (
                <option key={value} value={value}>
                  {LANGUAGE_NAMES[value]}
                </option>
              ))}
            </select>
          </label>
          <Button variant="primary" busy={busy} onClick={save}>
            Save
          </Button>
          <Button onClick={later} disabled={busy}>
            Not now
          </Button>
        </div>
        {failed && <p className="mt-2">That did not save. Try again, or choose Not now.</p>}
      </Notice>
    </div>
  );
}
