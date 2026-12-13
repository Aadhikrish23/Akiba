import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { WatchButton } from './components/WatchButton';
import { watchServices } from './lib/services';

const NETFLIX = { site: 'Netflix', url: 'https://www.netflix.com/title/1' };
const CRUNCHY = { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/the-show' };
const HULU = { site: 'Hulu', url: 'https://www.hulu.com/the-show' };
const YOUTUBE = { site: 'YouTube', url: 'https://www.youtube.com/channel/1' };

afterEach(() => {
  window.localStorage.clear();
});

describe('which services are offered', () => {
  it('lists one link per known service, Crunchyroll first, and leaves out everything else', () => {
    const services = watchServices(
      [NETFLIX, YOUTUBE, { site: 'Amazon', url: 'https://www.amazon.com/x' }, HULU, CRUNCHY],
      null,
    );
    expect(services.map((service) => service.name)).toEqual([
      'Crunchyroll',
      'Netflix',
      'Hulu',
      'Prime Video',
    ]);
  });

  it('takes the Crunchyroll link of the title when the list has none, once, and only web links', () => {
    expect(
      watchServices([{ site: 'Netflix', url: 'javascript:alert(1)' }], CRUNCHY.url).map(
        (service) => service.name,
      ),
    ).toEqual(['Crunchyroll']);
    expect(watchServices([CRUNCHY], CRUNCHY.url)).toHaveLength(1);
  });
});

describe('The Watch button', () => {
  it('says so when no service lists the title, and has no button', () => {
    render(<WatchButton links={[YOUTUBE]} crunchyrollUrl={null} />);
    expect(screen.getByText('No streaming service lists this title.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers to watch again when the title is Completed', () => {
    render(<WatchButton links={[NETFLIX]} crunchyrollUrl={null} again />);
    expect(screen.getByRole('link', { name: /^Watch again on Netflix/ })).toBeTruthy();
  });

  it('is one link to the service when only one lists the title', () => {
    render(<WatchButton links={[NETFLIX]} crunchyrollUrl={null} />);
    const link = screen.getByRole('link', { name: /^Watch on Netflix/ });
    expect(link.getAttribute('href')).toBe(NETFLIX.url);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('opens a menu of the services when several list it, each opening in a new tab', async () => {
    const user = userEvent.setup();
    render(<WatchButton links={[NETFLIX, CRUNCHY]} crunchyrollUrl={null} />);
    expect(screen.queryByRole('link')).toBeNull();
    const button = screen.getByRole('button', { name: 'Watch' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('group', { name: 'Where to watch' });
    const links = within(menu).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([CRUNCHY.url, NETFLIX.url]);
    expect(links.every((link) => link.getAttribute('target') === '_blank')).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Where to watch' })).toBeNull();
  });

  it('remembers the choice only when asked, then goes straight to it', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<WatchButton links={[NETFLIX, CRUNCHY]} crunchyrollUrl={null} />);
    // Not asked: nothing is kept.
    await user.click(screen.getByRole('button', { name: 'Watch' }));
    await user.click(screen.getByRole('link', { name: /^Netflix/ }));
    expect(window.localStorage.getItem('akiba.watchService')).toBeNull();

    // Asked: it is kept, and the button then goes to that service.
    await user.click(screen.getByRole('button', { name: 'Watch' }));
    await user.click(screen.getByRole('checkbox', { name: 'Remember my choice' }));
    await user.click(screen.getByRole('link', { name: /^Netflix/ }));
    expect(window.localStorage.getItem('akiba.watchService')).toBe('Netflix');
    expect(screen.getByRole('link', { name: /^Watch on Netflix/ }).getAttribute('href')).toBe(
      NETFLIX.url,
    );

    // On another visit it is still there, and another service is one click away.
    unmount();
    render(<WatchButton links={[NETFLIX, CRUNCHY, HULU]} crunchyrollUrl={null} />);
    expect(screen.getByRole('link', { name: /^Watch on Netflix/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Choose another service' }));
    expect(screen.getByRole('link', { name: /^Hulu/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Forget Netflix' }));
    expect(window.localStorage.getItem('akiba.watchService')).toBeNull();
    expect(screen.getByRole('button', { name: 'Watch' })).toBeTruthy();
  });

  it('does not pretend: a remembered service that does not list the title is said so, never silently swapped', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('akiba.watchService', 'Hulu');
    render(<WatchButton links={[NETFLIX, CRUNCHY]} crunchyrollUrl={null} />);
    expect(screen.queryByRole('link')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Watch' }));
    expect(screen.getByText('Hulu does not list this title.')).toBeTruthy();
  });
});
