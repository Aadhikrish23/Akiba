import { describe, expect, it } from 'vitest';
import { groundPlan, isBareConfirmation } from './guard.js';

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
      expect(groundPlan(text, { say: 'You have completed 7 shows.', calls: [] }), text).toEqual({
        say: '',
        calls: [{ tool: 'stats' }],
      });
    }
  });

  it('keeps the calls the model made and adds the counts', () => {
    expect(
      groundPlan('How many shows have I completed?', {
        say: '',
        calls: [{ tool: 'my_library', status: 'completed' }],
      }).calls,
    ).toEqual([{ tool: 'stats' }, { tool: 'my_library', status: 'completed' }]);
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
