import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { CoverImage } from './components/CoverImage';
import { CoverPlaceholder, coverHue } from './components/CoverPlaceholder';

const violations = async (node: Element) =>
  (await axe.run(node)).violations.map((violation) => `${violation.id}: ${violation.help}`);

describe('coverHue', () => {
  it('is the same for the same title, whatever its case or padding', () => {
    expect(coverHue('Attack on Titan')).toBe(coverHue('Attack on Titan'));
    expect(coverHue('  attack on TITAN ')).toBe(coverHue('Attack on Titan'));
  });

  it('is a hue on the colour wheel and differs between titles', () => {
    const names = ['One Piece', 'Naruto', 'Frieren', 'Steins;Gate', 'A Silent Voice', 'Bleach'];
    const hues = names.map(coverHue);
    for (const hue of hues) {
      expect(Number.isInteger(hue)).toBe(true);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
    }
    expect(new Set(hues).size).toBeGreaterThan(3);
  });
});

describe('CoverPlaceholder', () => {
  it('prints the title and tints the tile from its hash', () => {
    const { container } = render(<CoverPlaceholder name="Frieren" plain="poster__plain" />);
    expect(screen.getByText('Frieren')).toBeTruthy();
    const tile = container.querySelector<HTMLElement>('.cover-tile');
    expect(tile?.style.getPropertyValue('--tile-hue')).toBe(String(coverHue('Frieren')));
    expect(tile?.classList.contains('poster__plain')).toBe(true);
  });

  it('prints initials on the smallest tiles', () => {
    render(<CoverPlaceholder name="Attack on Titan" plain="x" initials />);
    expect(screen.getByText('AO')).toBeTruthy();
  });

  it('is hidden from screen readers when the title is given beside it', () => {
    const { container } = render(
      <>
        <CoverPlaceholder name="Frieren" plain="tape__plain" />
        <a href="/title/1">Frieren</a>
      </>,
    );
    expect(container.querySelector('.cover-tile')?.getAttribute('aria-hidden')).toBe('true');
    // The title is in the accessibility tree once: the link.
    expect(screen.getAllByText('Frieren')).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Frieren' })).toHaveLength(1);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('stands alone as one named image, so its printed text is not read twice', () => {
    const { container } = render(
      <CoverPlaceholder name="Frieren" plain="poster__plain" note announce />,
    );
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'Frieren, no cover' })).toBeTruthy();
    expect(container.querySelector('[aria-hidden]')).toBeNull();
  });

  it('has no accessibility violations in either form', async () => {
    const { container } = render(
      <div>
        <CoverPlaceholder name="Frieren" plain="poster__plain" note announce />
        <a href="/title/2">One Piece</a>
        <CoverPlaceholder name="One Piece" plain="tape__plain" />
      </div>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

describe('CoverImage with no cover', () => {
  it('uses the shared tile, with the same hue for the same title', () => {
    const { container } = render(
      <>
        <CoverImage url={null} name="Frieren" plain="poster__plain" />
        <CoverImage url={null} name="Frieren" plain="tape__plain" decorative />
      </>,
    );
    const tiles = [...container.querySelectorAll<HTMLElement>('.cover-tile')];
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.style.getPropertyValue('--tile-hue')).toBe(
      tiles[1]?.style.getPropertyValue('--tile-hue'),
    );
    expect(container.querySelector('img')).toBeNull();
    // Named once (the first); the decorative one is hidden.
    expect(screen.getAllByRole('img', { name: 'Frieren, no cover' })).toHaveLength(1);
  });
});
