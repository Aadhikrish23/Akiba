import { describe, expect, it } from 'vitest';
import { isBareDecline, smallTalkReply } from './smalltalk.js';

describe('smallTalkReply', () => {
  it('greets, thanks and answers "what can you do" without the model', () => {
    for (const text of ['hi', 'Hey!', 'yo', "what's up", 'whats up?', 'hello', 'hey there']) {
      expect(smallTalkReply(text), text).toMatch(/tonight/i);
    }
    for (const text of ['thanks', 'Thank you!', 'thx', 'cool', 'nice', 'lol', 'great']) {
      expect(smallTalkReply(text), text).toBeDefined();
    }
    for (const text of ['what can you do', 'What can you do?', 'help', 'how do you work']) {
      const reply = smallTalkReply(text) ?? '';
      expect(reply, text).toMatch(/backlog/i);
      expect(reply, text).toMatch(/rate/i);
    }
  });

  it('only matches a whole message: a real request goes to the model', () => {
    for (const text of [
      'hey, rate Dandadan 8',
      'hi what should I watch tonight',
      'thanks, now show my backlog',
      'help me pick something',
      'nice try, mark Frieren ep 3 watched',
      'what can you do about my backlog size',
      '',
    ]) {
      expect(smallTalkReply(text), text).toBeUndefined();
    }
  });

  it('leaves "ok" and "yes" to the confirmation path', () => {
    expect(smallTalkReply('ok')).toBeUndefined();
    expect(smallTalkReply('yes')).toBeUndefined();
  });
});

describe('isBareDecline', () => {
  it('knows a message that only drops the waiting change', () => {
    for (const text of [
      'no',
      'Nope.',
      'cancel',
      'never mind',
      'nevermind',
      'leave it',
      'no thanks',
      'cancel it',
    ]) {
      expect(isBareDecline(text), text).toBe(true);
    }
  });
  it('leaves anything else to the model', () => {
    for (const text of ['no, rate it 9 instead', 'cancel my Frieren alerts', 'yes', 'nobody', '']) {
      expect(isBareDecline(text), text).toBe(false);
    }
  });

  it('answers a long greeting with chatter and no request', () => {
    expect(smallTalkReply('hey hey! long day, finally free to binge. whats up?')).toBeDefined();
    expect(smallTalkReply('hey whats up, recommend me something')).toBeUndefined();
  });
});
