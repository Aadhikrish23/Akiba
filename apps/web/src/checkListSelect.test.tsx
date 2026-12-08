import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { CheckListSelect, checkListLabel } from './components/CheckListSelect';

/**
 * The genre checklist: label text, the five-genre limit, Clear, the find box, the keyboard, and
 * accessibility. FR-DISC-006 (genre filter), doc 08 §6.
 */

const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Slice of Life'];

function Harness({
  start = [],
  seen,
  disabled = false,
}: {
  start?: string[];
  seen?: (value: string[]) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState<string[]>(start);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        throw new Error('the menu must never submit the form around it');
      }}
    >
      <CheckListSelect
        label="Genre"
        anyLabel="Any genre"
        options={GENRES}
        value={value}
        disabled={disabled}
        onChange={(next) => {
          seen?.(next);
          setValue(next);
        }}
      />
      <button type="button">After</button>
    </form>
  );
}

const setup = (props: Parameters<typeof Harness>[0] = {}) => {
  const user = userEvent.setup();
  const view = render(<Harness {...props} />);
  return { user, ...view };
};
const opener = () => screen.getByRole('button', { name: /^Genre/ });
const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent);
const ticked = () =>
  screen.queryAllByRole('option', { selected: true }).map((option) => option.textContent);

describe('CheckListSelect: the closed label', () => {
  it.each([
    [[], 'Any genre'],
    [['Action'], 'Action'],
    [['Action', 'Comedy'], 'Action, Comedy'],
    [['Action', 'Comedy', 'Drama'], 'Action +2'],
    [['Action', 'Comedy', 'Drama', 'Horror', 'Fantasy'], 'Action +4'],
  ])('%j reads %s', (picked, text) => {
    expect(checkListLabel(picked, 'Any genre')).toBe(text);
  });

  it('shows it on the button, whose name is the label and the choice', () => {
    setup({ start: ['Action', 'Comedy', 'Drama'] });
    expect(opener().textContent).toBe('Action +2');
    expect(screen.getByRole('button', { name: 'Genre Action +2' })).toBe(opener());
  });
});

describe('CheckListSelect: opening and ticking', () => {
  it('opens a menu with a find box and a tick box per name, and stays open while ticking', async () => {
    const { user } = setup();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(opener().getAttribute('aria-expanded')).toBe('false');
    await user.click(opener());
    expect(opener().getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('listbox', { name: 'Genre' });
    expect(list.getAttribute('aria-multiselectable')).toBe('true');
    expect(opener().getAttribute('aria-controls')).toBeTruthy();
    expect(optionNames()).toEqual(GENRES);
    // The keyboard is already in the find box.
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Find a genre' }));

    await user.click(screen.getByRole('option', { name: 'Action' }));
    await user.click(screen.getByRole('option', { name: 'Comedy' }));
    expect(screen.getByRole('listbox')).toBeTruthy(); // still open
    expect(ticked()).toEqual(['Action', 'Comedy']);
    expect(opener().textContent).toBe('Action, Comedy');
    expect(screen.getByText('selected', { exact: false }).textContent).toBe(
      '2 selected · all must match',
    );
    // Un-ticking works the same way.
    await user.click(screen.getByRole('option', { name: 'Action' }));
    expect(ticked()).toEqual(['Comedy']);
  });

  it('reports the choice in the order it was made', async () => {
    const seen: string[][] = [];
    const { user } = setup({ seen: (value) => seen.push(value) });
    await user.click(opener());
    await user.click(screen.getByRole('option', { name: 'Drama' }));
    await user.click(screen.getByRole('option', { name: 'Action' }));
    expect(seen).toEqual([['Drama'], ['Drama', 'Action']]);
  });

  it('refuses a sixth genre with a short message, and takes it once one is un-ticked', async () => {
    const { user } = setup({ start: ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy'] });
    await user.click(opener());
    await user.click(screen.getByRole('option', { name: 'Horror' }));
    expect(ticked()).toHaveLength(5);
    expect(ticked()).not.toContain('Horror');
    expect(
      screen.getByText('You can pick up to 5 genres. Untick one to add another.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('option', { name: 'Fantasy' }));
    expect(screen.queryByText(/You can pick up to 5/)).toBeNull();
    await user.click(screen.getByRole('option', { name: 'Horror' }));
    expect(ticked()).toContain('Horror');
  });

  it('Clear un-ticks everything and is off when nothing is ticked', async () => {
    const { user } = setup({ start: ['Action', 'Comedy'] });
    await user.click(opener());
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(ticked()).toEqual([]);
    expect(opener().textContent).toBe('Any genre');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(true);
    // The menu stays open and the keyboard is back in the find box.
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Find a genre' }));
  });

  it('Done closes the menu and puts the keyboard back on the button', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it('offers a ticked name that is not in the list (it may still be loading), so it can be un-ticked', async () => {
    const { user } = setup({ start: ['Mecha'] });
    await user.click(opener());
    expect(optionNames()[0]).toBe('Mecha');
    expect(ticked()).toEqual(['Mecha']);
    await user.click(screen.getByRole('option', { name: 'Mecha' }));
    expect(ticked()).toEqual([]);
  });

  it('matches a ticked name without regard to case (a link may say "action")', async () => {
    const { user } = setup({ start: ['action'] });
    await user.click(opener());
    expect(ticked()).toEqual(['Action']);
  });
});

describe('CheckListSelect: the find box', () => {
  it('filters the list as you type, keeps the ticks, and says when nothing matches', async () => {
    const { user } = setup({ start: ['Drama'] });
    await user.click(opener());
    await user.keyboard('ac');
    expect(optionNames()).toEqual(['Action']);
    await user.clear(screen.getByRole('combobox', { name: 'Find a genre' }));
    await user.keyboard('dra');
    expect(optionNames()).toEqual(['Drama']);
    expect(ticked()).toEqual(['Drama']);
    await user.clear(screen.getByRole('combobox', { name: 'Find a genre' }));
    await user.keyboard('zzz');
    // The list is still there, holding one line that cannot be ticked.
    const [none] = screen.getAllByRole('option');
    expect(none?.textContent).toBe('No genre matches “zzz”.');
    expect(none?.getAttribute('aria-disabled')).toBe('true');
    expect(optionNames()).toHaveLength(1);
  });

  it('typing on the closed button opens the menu already filtered', async () => {
    const { user } = setup();
    opener().focus();
    await user.keyboard('h');
    expect(optionNames()).toEqual(['Horror']);
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Find a genre' }).value).toBe(
      'h',
    );
  });

  it('a space inside a search is a space, so "slice of life" can be found', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.keyboard('slice of');
    expect(optionNames()).toEqual(['Slice of Life']);
    expect(ticked()).toEqual([]);
  });
});

describe('CheckListSelect: the keyboard', () => {
  it('Down and Up move the highlight, Space ticks, and focus never leaves the find box', async () => {
    const { user } = setup();
    opener().focus();
    await user.keyboard('{ArrowDown}');
    const finder = screen.getByRole('combobox', { name: 'Find a genre' });
    expect(document.activeElement).toBe(finder);
    expect(finder.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Action' }).id,
    );
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(finder.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Comedy' }).id,
    );
    await user.keyboard(' ');
    expect(ticked()).toEqual(['Comedy']);
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}'); // stops at the top
    await user.keyboard(' ');
    expect(ticked()).toEqual(['Action', 'Comedy']);
    expect(document.activeElement).toBe(finder);
  });

  it('Enter ticks too and never submits the form around the menu', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.keyboard('{ArrowDown}{Enter}');
    expect(ticked()).toEqual(['Adventure']);
  });

  it('typing then Down moves through the matches only', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.keyboard('a');
    // Action, Adventure, Drama, Fantasy, Horror, Slice of Life... all contain "a"? Only some.
    const shown = optionNames();
    expect(shown).toEqual(['Action', 'Adventure', 'Drama', 'Fantasy']);
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}'); // stops at the end
    await user.keyboard('{Enter}');
    expect(ticked()).toEqual(['Fantasy']);
  });

  it('Escape closes the menu, keeps the ticks and returns to the button', async () => {
    const { user } = setup({ start: ['Action'] });
    await user.click(opener());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(opener().textContent).toBe('Action');
  });

  it('Tab closes the menu and carries on to the next control', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.tab();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });

  it('a click outside closes it', async () => {
    const { user } = setup();
    await user.click(opener());
    await user.click(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens with Enter or Space on the button, with the first ticked name highlighted', async () => {
    const { user } = setup({ start: ['Drama'] });
    opener().focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(
      screen.getByRole('combobox', { name: 'Find a genre' }).getAttribute('aria-activedescendant'),
    ).toBe(screen.getByRole('option', { name: 'Drama' }).id);
  });
});

describe('CheckListSelect: states and accessibility', () => {
  it('is off when disabled, and closes if it becomes disabled while open', async () => {
    const { user, rerender } = setup();
    await user.click(opener());
    expect(screen.getByRole('listbox')).toBeTruthy();
    rerender(<Harness disabled />);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(opener().hasAttribute('disabled')).toBe(true);
  });

  it('has no axe violations, closed or open', async () => {
    const { user, container } = setup({ start: ['Action'] });
    const run = async () =>
      (
        await axe.run(container, {
          rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
        })
      ).violations.map((violation) => `${violation.id}: ${violation.help}`);
    expect(await run()).toEqual([]);
    await user.click(opener());
    expect(await run()).toEqual([]);
    await user.keyboard('zzz');
    expect(await run()).toEqual([]);
  });

  it('names the menu parts for a screen reader', async () => {
    const { user } = setup({ start: ['Action'] });
    await user.click(opener());
    const panel = document.getElementById(opener().getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    expect(within(panel!).getByRole('combobox', { name: 'Find a genre' })).toBeTruthy();
    expect(within(panel!).getByRole('listbox', { name: 'Genre' })).toBeTruthy();
    expect(within(panel!).getByRole('option', { name: 'Action', selected: true })).toBeTruthy();
    expect(within(panel!).getByRole('option', { name: 'Comedy', selected: false })).toBeTruthy();
  });
});
