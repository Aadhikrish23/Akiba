/** "GMT+9" for a zone, so the list says what each name means. */
function offsetOf(zone: string): string {
  try {
    return (
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
        .formatToParts(new Date())
        .find((part) => part.type === 'timeZoneName')?.value ?? ''
    );
  } catch {
    return '';
  }
}

/** Every zone the browser knows, plus the one saved on the account (an old free-text value stays selectable). */
export function zoneOptions(saved: string): { value: string; label: string }[] {
  let names: string[];
  try {
    names = Intl.supportedValuesOf('timeZone');
  } catch {
    names = [];
  }
  const all = new Set(['UTC', ...names, saved]);
  return [...all]
    .sort()
    .map((value) => ({ value, label: `${value} (${offsetOf(value) || 'UTC'})` }));
}
