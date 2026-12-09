import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// findBy and waitFor give up after 1 s by default, which a busy CI runner can take to open a page.
configure({ asyncUtilTimeout: 3_000 });

// jsdom has no layout; components that call scrollIntoView or similar need these stubs later.
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});
