import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ReportButton } from './ReportButton';

describe('ReportButton', () => {
  it('asks first and sends nothing until the second press', async () => {
    const onReport = vi.fn().mockResolvedValue(undefined);
    render(<ReportButton failed={false} onReport={onReport} />);
    await userEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
    expect(onReport).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'wrong show');
    await userEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(onReport).toHaveBeenCalledWith('wrong show');
    expect(await screen.findByText(/Thanks, reported/)).toBeTruthy();
  });

  it('offers the report in words when the answer failed, and lets the user back out', async () => {
    const onReport = vi.fn();
    render(<ReportButton failed onReport={onReport} />);
    expect(screen.getByText(/That did not work/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Report this' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onReport).not.toHaveBeenCalled();
  });

  it('says so when sending fails', async () => {
    render(<ReportButton failed={false} onReport={() => Promise.reject(new Error('x'))} />);
    await userEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not send');
  });
});
