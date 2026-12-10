import { describe, expect, it } from 'vitest';
import {
  groundPlan,
  groundingFor,
  isBareConfirmation,
  looksLikeGibberish,
  moodOf,
  statsFocus,
  statsFoci,
} from './guard.js';
import type { Plan } from './plan.js';
import type { ShelfItem } from './shelf.js';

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

  it('drops the model sentence next to any change call', () => {
    const plan = groundPlan('rate Dandadan 8', {
      say: 'Sorry, I cannot do that. Nothing changes until you press Confirm.',
      calls: [{ tool: 'set_rating', title: 'Dandadan', rating: 8 }],
    });
    expect(plan.say).toBe('');
    expect(plan.calls).toHaveLength(1);
  });

  it('keeps the model sentence when the plan only reads', () => {
    const plan = groundPlan('hmm', { say: 'Sure.', calls: [{ tool: 'my_library' }] });
    expect(plan.say).toBe('Sure.');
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

  it('answers several things when a question asks several', () => {
    expect(statsFoci('how many shows completed and how many hours watched')).toEqual([
      'counts',
      'hours',
    ]);
  });
});

describe('air status and next season', () => {
  const read = (title: string): Plan['calls'] => [{ tool: 'title_details', title }];

  it('turns "is X done airing" into a lookup of X with nothing said', () => {
    for (const [text, title] of [
      ['is aot done airing', 'aot'],
      ['is attack on titan still airing or finished', 'attack on titan'],
      ['Is Frieren still airing?', 'Frieren'],
    ] as const) {
      const plan = groundPlan(text, { say: 'I can check that for you.', calls: [] });
      expect(plan, text).toEqual({ say: '', calls: read(title) });
    }
  });

  it('keeps the title the model chose and drops a wrong tool', () => {
    expect(
      groundPlan('is aot done airing', { say: '', calls: [{ tool: 'title_details', title: 'l3' }] })
        .calls,
    ).toEqual(read('l3'));
    expect(
      groundPlan('is aot done airing', { say: '', calls: [{ tool: 'search', query: 'aot' }] })
        .calls,
    ).toEqual(read('aot'));
  });

  it('uses the title being discussed for "is it still airing"', () => {
    const plan = groundPlan(
      'is it still airing?',
      { say: '', calls: [] },
      { pronounReferent: 'l2' },
    );
    expect(plan.calls).toEqual(read('l2'));
    expect(groundPlan('is it still airing?', { say: 'ok', calls: [] }).calls).toEqual([]);
  });

  it('searches "<title> season N" for "when does X sN come out"', () => {
    for (const text of [
      'when does frieren s2 come out',
      'When does Frieren season 2 come out?',
      'when is frieren 2nd season coming out',
    ]) {
      const plan = groundPlan(text, { say: '', calls: read('l1') });
      expect(plan.say, text).toBe('');
      expect(plan.calls.map((c) => (c.tool === 'search' ? c.query.toLowerCase() : c.tool))).toEqual(
        ['frieren season 2'],
      );
    }
  });

  it('keeps the model search when it already names the season', () => {
    const calls: Plan['calls'] = [{ tool: 'search', query: 'Sousou no Frieren season 2' }];
    expect(groundPlan('when does frieren s2 come out', { say: 'x', calls }).calls).toEqual(calls);
  });

  it('leaves other questions alone', () => {
    const plan = { say: 'Sure.', calls: [] };
    expect(groundPlan('when does frieren air next', plan)).toBe(plan);
    expect(groundPlan('is frieren good', plan).calls).toEqual([
      { tool: 'title_details', title: 'frieren' },
    ]);
  });
});

describe('moods', () => {
  it('reads the mood from the words', () => {
    expect(moodOf('something chill')).toBe('chill');
    expect(moodOf('a relaxing cozy night')).toBe('chill');
    expect(moodOf('nah something hype')).toBe('hype');
    expect(moodOf('want action or something intense')).toBe('hype');
    expect(moodOf('i want to cry')).toBe('emotional');
    expect(moodOf('something funny, a comedy')).toBe('funny');
    expect(moodOf('what should i watch')).toBeUndefined();
  });

  it('overrides the mood on a tonight call', () => {
    expect(
      groundPlan('what should i watch tonight something chill', {
        say: '',
        calls: [{ tool: 'tonight', mood: 'hype' }],
      }).calls,
    ).toEqual([{ tool: 'tonight', mood: 'chill' }]);
    expect(
      groundPlan('what should i watch tonight something chill', {
        say: '',
        calls: [{ tool: 'tonight' }],
      }).calls,
    ).toEqual([{ tool: 'tonight', mood: 'chill' }]);
  });

  it('adds tonight when a mood is asked for and the plan has none', () => {
    for (const [text, mood] of [
      ['nah something hype', 'hype'],
      ['i want something sad tonight', 'emotional'],
      ['anything funny to watch', 'funny'],
    ] as const) {
      expect(groundPlan(text, { say: 'Sure!', calls: [] }), text).toEqual({
        say: '',
        calls: [{ tool: 'tonight', mood }],
      });
    }
  });

  it('does not add tonight to changes, stats or a genre listing', () => {
    const rate: Plan = { say: '', calls: [{ tool: 'set_rating', title: 'l1', rating: 8 }] };
    expect(groundPlan('rate it 8, it was so funny to watch', rate).calls).toEqual(rate.calls);
    const stats = groundPlan('how many action shows have i watched', { say: '', calls: [] });
    expect(stats.calls.map((c) => c.tool)).toEqual(['stats']);
    const listing: Plan = { say: '', calls: [{ tool: 'my_library', genre: 'Action' }] };
    expect(groundPlan('show my action anime', listing).calls).toEqual(listing.calls);
  });

  it('turns "something like X" into similar-to picks for that title', () => {
    const calls: Plan['calls'] = [{ tool: 'recommendations' }];
    expect(groundPlan('recommend something like frieren', { say: '', calls }).calls).toEqual([
      { tool: 'recommendations', like: 'frieren' },
    ]);
  });

  it('shows a repeated read once and drops the lead-in before a mood list', () => {
    const calls: Plan['calls'] = [
      { tool: 'tonight', mood: 'funny' },
      { tool: 'tonight', mood: 'funny' },
    ];
    const plan = groundPlan('something funny tonight', { say: 'Here you go.', calls });
    expect(plan.calls).toEqual([{ tool: 'tonight', mood: 'funny' }]);
    expect(plan.say).toBe('');
  });

  it('answers a mood request with tonight, not generic recommendations', () => {
    const calls: Plan['calls'] = [{ tool: 'recommendations' }];
    expect(groundPlan('recommend something intense', { say: '', calls }).calls).toEqual([
      { tool: 'tonight', mood: 'hype' },
    ]);
  });
});

describe('a count about the title being discussed', () => {
  const shelf = [
    { titleId: 't1', name: 'Sousou no Frieren', names: ['Sousou no Frieren', 'Frieren'] },
    { titleId: 't2', name: 'Dandadan', names: ['Dandadan'] },
  ] as unknown as ShelfItem[];
  const localIds = new Map([
    ['l1', shelf[0]!],
    ['l2', shelf[1]!],
  ]);
  const prompt = (focus: string[], cards: { name: string; local?: string }[]) => ({
    focus,
    cards,
    localIds,
  });

  it('is a follow-up with a pronoun, a named shelf title, or a focus and no whole-shelf noun', () => {
    const focused = prompt(['l1'], [{ name: 'Sousou no Frieren', local: 'l1' }]);
    expect(groundingFor('and how many have i seen', focused, shelf).followUp).toBe(true);
    expect(groundingFor('how many have i seen of it', prompt([], []), shelf).followUp).toBe(true);
    expect(groundingFor('how many have i seen of dandadan', prompt([], []), shelf).followUp).toBe(
      true,
    );
    expect(groundingFor('how many have i watched', prompt([], [{ name: 'Steins;Gate' }]), shelf).followUp).toBe(true); // prettier-ignore
  });

  it('is not one for a whole-shelf question or with nothing being discussed', () => {
    const focused = prompt(['l1'], [{ name: 'Sousou no Frieren', local: 'l1' }]);
    expect(groundingFor('how many shows have i completed', focused, shelf).followUp).toBe(false);
    expect(groundingFor('how many hours have i watched in total', focused, shelf).followUp).toBe(
      false,
    );
    expect(groundingFor('how many have i seen', prompt([], []), shelf).followUp).toBe(false);
  });

  it('asks for the title, never the stats dump', () => {
    const focused = prompt(['l1'], [{ name: 'Sousou no Frieren', local: 'l1' }]);
    const grounding = groundingFor('and how many have i seen', focused, shelf);
    expect(
      groundPlan('and how many have i seen', { say: 'x', calls: [{ tool: 'stats' }] }, grounding),
    ).toEqual({
      say: '',
      calls: [{ tool: 'title_details', title: 'l1' }],
    });
  });

  it('keeps a lookup the model made of that title', () => {
    const grounding = { followUp: true, referent: 'l1' };
    const calls: Plan['calls'] = [{ tool: 'my_library', status: 'watching' }];
    expect(groundPlan('how many have i seen', { say: '', calls }, grounding).calls).toEqual(calls);
  });

  it('uses the shelf counts when it is not a follow-up', () => {
    expect(groundPlan('how many have i seen', { say: '', calls: [] }).calls).toEqual([
      { tool: 'stats' },
    ]);
  });
});

describe('who "it" and "the second one" are', () => {
  const none = new Map();
  const cards = [
    { name: 'Violet Evergarden' },
    { name: 'Steins;Gate' },
    { name: 'Clannad', local: 'l4' },
  ];

  it('counts the cards for "the second one" and takes the first for "it"', () => {
    const base = { focus: [], cards, localIds: none };
    expect(groundingFor('is the second one any good', base, []).ordinalReferent).toBe(
      'Steins;Gate',
    );
    expect(groundingFor('what about the third one', base, []).ordinalReferent).toBe('l4');
    expect(groundingFor('the last one?', base, []).ordinalReferent).toBe('l4');
    expect(groundingFor('is it good', base, []).pronounReferent).toBe('Violet Evergarden');
  });

  it('lets the focus win for "it"', () => {
    expect(
      groundingFor('is it good', { focus: ['l2'], cards, localIds: none }, []).pronounReferent,
    ).toBe('l2');
  });

  it('turns "is it good" into a lookup of that title', () => {
    const grounding = groundingFor(
      'is it good',
      { focus: [], cards: [{ name: 'Steins;Gate' }], localIds: none },
      [],
    );
    expect(groundPlan('is it good', { say: 'Yes!', calls: [] }, grounding)).toEqual({
      say: '',
      calls: [{ tool: 'title_details', title: 'Steins;Gate' }],
    });
  });

  it('points a lookup at card two for "the second one", whatever title the model used', () => {
    const grounding = groundingFor(
      'is the second one any good',
      { focus: [], cards, localIds: none },
      [],
    );
    expect(
      groundPlan(
        'is the second one any good',
        { say: '', calls: [{ tool: 'title_details', title: 'Violet Evergarden' }] },
        grounding,
      ).calls,
    ).toEqual([{ tool: 'title_details', title: 'Steins;Gate' }]);
  });
});

describe('a correction in the same message', () => {
  const nameOf = (title: string): string => (title === 'l1' ? 'My Hero Academia Season 3' : title);
  const two: Plan['calls'] = [
    { tool: 'set_rating', title: 'Dandadan', rating: 8 },
    { tool: 'set_rating', title: 'My Hero Academia', rating: 7 },
  ];

  it('drops the change that was taken back', () => {
    for (const text of [
      'rate dandadan 8 wait no, rate my hero 7',
      'rate dandadan 8, actually rate my hero 7',
      'rate dandadan 8 sorry i meant my hero 7',
    ]) {
      expect(groundPlan(text, { say: '', calls: two }, { nameOf }).calls, text).toEqual([two[1]]);
    }
  });

  it('keeps both when nothing was taken back', () => {
    expect(
      groundPlan('rate dandadan 8 and rate my hero 7', { say: '', calls: two }, { nameOf }).calls,
    ).toEqual(two);
  });

  it('keeps a change when the correction names it again', () => {
    expect(
      groundPlan(
        'rate dandadan 8 wait no, rate dandadan 9 and my hero 7',
        { say: '', calls: two },
        { nameOf },
      ).calls,
    ).toEqual(two);
  });
});

describe('a season the user did not name', () => {
  const nameOf = (title: string): string => (title === 'l1' ? 'My Hero Academia Season 3' : title);

  it('hands the base name to the resolver so a tie is asked about', () => {
    for (const title of ['My Hero Academia Season 3', 'l1', 'My Hero Academia 3rd Season']) {
      const plan = groundPlan(
        'rate my hero 7',
        { say: '', calls: [{ tool: 'set_rating', title, rating: 7 }] },
        { nameOf },
      );
      expect(plan.calls, title).toEqual([
        { tool: 'set_rating', title: 'My Hero Academia', rating: 7 },
      ]);
    }
  });

  it('keeps the season the user did name', () => {
    const calls: Plan['calls'] = [
      { tool: 'set_rating', title: 'My Hero Academia Season 3', rating: 7 },
    ];
    expect(groundPlan('rate my hero season 3 a 7', { say: '', calls }, { nameOf }).calls).toEqual(
      calls,
    );
  });
});

describe('gibberish', () => {
  it('knows keyboard mashing from words', () => {
    for (const text of ['asdfgh', 'asdfgh jkl', 'qwerty', 'hjkhjkhjk', 'zxcvbn', '???']) {
      expect(looksLikeGibberish(text), text).toBe(true);
    }
    for (const text of ['hola', 'what is this', 'Dandadan', 'rate it 8', 'hmm', 'ok so', 'xd']) {
      expect(looksLikeGibberish(text), text).toBe(false);
    }
  });

  it('drops the model sentence so the English help text shows', () => {
    expect(groundPlan('asdfgh jkl', { say: 'No entiendo lo que dices.', calls: [] })).toEqual({
      say: '',
      calls: [],
    });
    const spanish = { say: 'Te propongo algo tranquilo.', calls: [] };
    expect(groundPlan('hola, que veo esta noche', spanish)).toBe(spanish);
  });
});

describe('"show my backlog"', () => {
  it('lists the plan-to-watch shelf instead of the stats summary', () => {
    expect(groundPlan('Show my backlog', { say: '', calls: [{ tool: 'stats' }] }).calls).toEqual([
      { tool: 'my_library', status: 'planned' },
    ]);
  });

  it('leaves "how many episodes are left in my backlog" to the stats', () => {
    expect(
      groundPlan('how many episodes are left in my backlog', {
        say: '',
        calls: [{ tool: 'stats', focus: 'backlog' }],
      }).calls,
    ).toEqual([{ tool: 'stats', focus: 'backlog' }]);
  });
});

describe('tonight limits', () => {
  const tonight = { say: '', calls: [{ tool: 'tonight' as const, mood: 'scary' as const }] };
  const call = (text: string) =>
    groundPlan(text, tonight).calls.find((c) => c.tool === 'tonight') as {
      max_episodes?: number;
      avoid?: string[];
    };

  it('treats "under 13 episodes" as 12 or fewer, and "up to 13" as 13', () => {
    expect(call('something under 13 episodes').max_episodes).toBe(12);
    expect(call('something up to 13 episodes').max_episodes).toBe(13);
  });

  it('turns "nothing with gore" and "no romance" into genres to avoid', () => {
    expect(call('something scary but nothing with gore').avoid).toEqual(['gore']);
    expect(call('anything tonight, no romance and without ecchi').avoid).toEqual([
      'romance',
      'ecchi',
    ]);
    expect(call('something scary').avoid).toBeUndefined();
  });
});
