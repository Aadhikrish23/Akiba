import { describe, expect, it } from 'vitest';
import { groundPlan, isBareConfirmation, statsFocus } from './guard.js';

describe('isBareConfirmation', () => {
  it('knows a message that only says "go on"', () => {
    for (const text of [
      'yes',
      'OK.',
      'do it',
      'Yes please, confirm it',
      'Confirm it, go ahead and apply everything',
      'apply all the changes',
    ]) {
      expect(isBareConfirmation(text), text).toBe(true);
    }
  });

  it('leaves anything that asks for something to the model', () => {
    for (const text of [
      'thanks',
      'yes, and rate Dandadan 8',
      'do I have Hyouka?',
      'go on to episode 5',
      'apply 9 instead',
      'please',
      '',
    ]) {
      expect(isBareConfirmation(text), text).toBe(false);
    }
  });
});

describe('groundPlan', () => {
  it('answers a shelf count from the data, never from the model', () => {
    for (const text of [
      'How many shows have I completed?',
      'how many anime are on my list',
      'How many have I dropped?',
      'How many fantasy shows have I finished?',
      'How much time have I spent watching?',
    ]) {
      const plan = groundPlan(text, { say: 'You have completed 7 shows.', calls: [] });
      expect(plan.say, text).toBe('');
      expect(plan.calls, text).toHaveLength(1);
      expect(plan.calls[0]?.tool, text).toBe('stats');
    }
  });

  it('keeps the calls the model made and adds the counts', () => {
    expect(
      groundPlan('How many shows have I completed?', {
        say: '',
        calls: [{ tool: 'my_library', status: 'completed' }],
      }).calls,
    ).toEqual([
      { tool: 'stats', focus: 'counts' },
      { tool: 'my_library', status: 'completed' },
    ]);
  });

  it('leaves other questions as the model planned them', () => {
    for (const text of [
      'How many episodes does Frieren have?',
      'How many seasons of anime did that studio make?',
      'What should I watch tonight?',
    ]) {
      const plan = { say: 'Sure.', calls: [] };
      expect(groundPlan(text, plan), text).toBe(plan);
    }
  });
});

describe('statsFocus', () => {
  it('names the one part of the summary a question asks about', () => {
    expect(statsFocus('How many shows have I completed?')).toBe('counts');
    expect(statsFocus('How many hours have I watched?')).toBe('hours');
    expect(statsFocus("What's my average rating?")).toBe('rating');
    expect(statsFocus('how many episodes are left in my backlog')).toBe('backlog');
    expect(statsFocus('how many of my favourite genres')).toBe('taste');
    expect(statsFocus('how many have I')).toBeUndefined();
  });

  it('puts the focus on the stats call it forces', () => {
    const plan = groundPlan('How many hours have I watched?', { say: 'x', calls: [] });
    expect(plan.calls).toEqual([{ tool: 'stats', focus: 'hours' }]);
  });
});
