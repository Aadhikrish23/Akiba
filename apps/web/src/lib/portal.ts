/**
 * Where dialogs and pop-overs are mounted. Standalone that is the page body; inside Hina it is Akiba's own root, so
 * the scoped styles (everything the plugin ships is limited to `#akiba-root`) still apply to them.
 */
export function portalRoot(): HTMLElement {
  return document.getElementById('akiba-root') ?? document.body;
}
