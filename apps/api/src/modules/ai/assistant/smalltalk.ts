/**
 * Messages code answers by itself, with no model and no quota: greetings, thanks, "what can you
 * do", and a bare "no" that drops a waiting change. Whole message only: anything that also asks for
 * something ("hey, rate Dandadan 8") is left to the model.
 */

const words = (message: string): string =>
  (
    message
      .toLowerCase()
      .replace(/['’]/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ');

const GREETING =
  /^(?:(?:hi|hey|hello|yo|hiya|howdy|sup|heya|hey hey)(?: there| again)?|whats up|wassup|good (?:morning|afternoon|evening))$/;
const THANKS =
  /^(?:thanks|thank you|thx|ty|cheers|many thanks)(?: a lot| so much| very much| a ton)?$/;
const ACK =
  /^(?:cool|nice|great|awesome|sweet|neat|lol|lmao|haha|hehe|got it|noted|perfect|love it)$/;
const CAPABILITIES =
  /^(?:help|help me|what can you do|what do you do|what can i ask(?: you)?|how do you work|how does this work|what can you help with)$/;
const DECLINE =
  /^(?:no|nope|nah|cancel|never mind|nevermind|leave it|forget it|dont|no thanks|no thank you|cancel it|no cancel|no leave it)$/;

const OPENER = /^(?:hi+|he+y+|hello+|yo+|hiya|howdy|sup|he+ya|hey hey)(?: |$)/;
const REQUEST =
  /\b(?:watch|recommend|suggest|something|anything|rate|mark|add|drop|remove|how|what|when|which|who|why|show|list|find|tell|give|is|are|do|does|can|need|want|pick|airing|backlog|stats|tonight)\b/;

const GREETING_REPLY =
  'Hey! Want me to line something up for tonight, show your backlog, check what is airing, or rate something you just finished?';
const THANKS_REPLY = 'Anytime! Ping me if you want something lined up for tonight.';
const ACK_REPLY = 'Glad you like it. Anything else you want to check or log?';
const CAPABILITIES_REPLY = [
  'I can look after your shelf with you. Try:',
  '• “What should I watch tonight?” (add “something chill” or “hype” if you want a mood)',
  '• “Show my backlog”, or what you are watching, completed or planned',
  '• “What is airing this week?” or “Is Frieren still airing?”',
  '• “Rate Dandadan 8”, “Mark Frieren episode 12 watched”, “Add Hyouka to plan to watch”, “Drop that one”',
  '• “Recommend me something” or “How many hours have I watched?”',
  'Anything that changes your shelf waits for you to press Confirm first.',
].join('\n');

/** A friendly canned reply when the whole message is small talk, else undefined. */
export function smallTalkReply(message: string): string | undefined {
  const text = words(message);
  if (text === '') return undefined;
  if (GREETING.test(text)) return GREETING_REPLY;
  // "yo! back for another binge night": a greeting with chatter and no request.
  if (OPENER.test(text) && text.split(' ').length <= 14 && !REQUEST.test(text))
    return GREETING_REPLY;
  if (THANKS.test(text)) return THANKS_REPLY;
  if (ACK.test(text)) return ACK_REPLY;
  if (CAPABILITIES.test(text)) return CAPABILITIES_REPLY;
  return undefined;
}

/** A message that only says "no, drop it" (meant for a waiting proposal). */
export function isBareDecline(message: string): boolean {
  return DECLINE.test(words(message));
}
