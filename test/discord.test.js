'use strict';

// Set this before loading the router so the config module sees it. The analysis
// channel is a destination, not an invitation: chatter there must stay quiet.
process.env.ANALYSIS_CHANNEL_ID = 'analysis-channel';
process.env.GEMINI_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert/strict');

const { shouldRespondMessage, handleTextForTests, __linkForTests } = require('../dist/discord/router');

const client = { user: { id: 'bot-1' } };

function message(overrides = {}) {
  return {
    author: { bot: false, id: 'user-1' },
    channelId: 'general-channel',
    channel: { isDMBased: () => false },
    mentions: { users: { has: () => false }, repliedUser: null },
    ...overrides
  };
}

test('guild messages without a mention or reply stay silent', () => {
  assert.equal(shouldRespondMessage(message(), client), false);
  assert.equal(
    shouldRespondMessage(message({ channelId: 'analysis-channel' }), client),
    false,
    'the configured analysis channel must not auto-trigger a reply'
  );
  assert.equal(
    shouldRespondMessage(message({ content: 'what are my stats?' }), client),
    false,
    'plain guild text is not a tag, even when it asks for stats'
  );
});

test('a direct mention or reply to the bot is a valid tag', () => {
  assert.equal(
    shouldRespondMessage(
      message({ mentions: { users: { has: (id) => id === 'bot-1' }, repliedUser: null } }),
      client
    ),
    true
  );
  assert.equal(
    shouldRespondMessage(
      message({ mentions: { users: { has: () => false }, repliedUser: { id: 'bot-1' } } }),
      client
    ),
    true
  );
});

test('DMs work without a literal mention, bot authors never trigger', () => {
  assert.equal(shouldRespondMessage(message({ channel: { isDMBased: () => true } }), client), true);
  assert.equal(shouldRespondMessage(message({ author: { bot: true, id: 'bot-2' } }), client), false);
});

test('a tagged casual message does not dump the stat card', async () => {
  const replies = await handleTextForTests('casual-user', 'hello there');
  assert.ok(replies.length > 0);
  assert.ok(
    replies.every((text) => !/standard games|win rate|K\/D|coach card|last \d+ standard matches/i.test(text)),
    `unexpected stat dump: ${replies.join(' | ')}`
  );
});

test('an expired linked sample refreshes instead of asking for the Riot ID again', async () => {
  __linkForTests('linked-user', 'DEMO#1234');
  const replies = await handleTextForTests('linked-user', 'coach me');
  const text = replies.join(' ');
  assert.ok(replies.length > 0);
  assert.ok(!text.includes('No sample loaded for you yet'), `re-asked for ID: ${text}`);
  assert.ok(/refreshing|focus|standard games|demo/i.test(text), `no refresh or coach output: ${text}`);
});
