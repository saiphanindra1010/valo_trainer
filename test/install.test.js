'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpFile = path.join(os.tmpdir(), `coach-pool-test-${process.pid}.json`);
process.env.DATA_FILE = tmpFile;
process.env.GEMINI_API_KEY = '';
process.env.ALLOWED_GUILD_IDS = 'allowed-guild';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildInviteUrl, missingPermissions, requiredPermissionBits, tokenMatches, newShareToken } = require('../dist/util');
const { loadPersisted, savePersisted, persistEnabled } = require('../dist/persist');
const { saveSnapshot, getSnapshot, clearSnapshotsForTests, hydrateSnapshotsFromDisk } = require('../dist/dashboard/store');
const {
  shouldRespondMessage,
  handleTextForTests,
  parseAllRiotIds,
  guildBudgetAllows,
  recordGuildPull,
  hydrateLinksFromDisk,
  clearUserState
} = require('../dist/discord/router');
const { parseV4Match } = require('../dist/data/henrik');
const F = require('./helpers');

test.after(() => {
  try {
    fs.unlinkSync(tmpFile);
  } catch {}
});

test('invite url carries minimum permissions and guild preselect', () => {
  const url = buildInviteUrl('123456789', 'guild-1');
  assert.ok(url.startsWith('https://discord.com/oauth2/authorize?'));
  assert.ok(url.includes('client_id=123456789'));
  assert.ok(url.includes(`permissions=${requiredPermissionBits().toString()}`));
  assert.ok(url.includes('guild_id=guild-1'));
  assert.ok(url.includes('scope=bot+applications.commands') || url.includes('scope=bot%20applications.commands'));
  assert.equal(missingPermissions(requiredPermissionBits()).length, 0);
  assert.deepEqual(missingPermissions(0n), [
    'ViewChannel',
    'SendMessages',
    'EmbedLinks',
    'AttachFiles',
    'ReadMessageHistory',
    'UseApplicationCommands'
  ]);
});

test('share tokens are unguessable enough and compared exactly', () => {
  const a = newShareToken();
  const b = newShareToken();
  assert.equal(a.length, 32);
  assert.notEqual(a, b);
  assert.equal(tokenMatches(a, a), true);
  assert.equal(tokenMatches(a, b), false);
  assert.equal(tokenMatches(undefined, 'anything'), true);
  assert.equal(tokenMatches(a, null), false);
});

test('persist round-trips links and snapshots through DATA_FILE', () => {
  assert.equal(persistEnabled(), true);
  savePersisted({ version: 1, links: { 'user-1': 'Wick#aim' }, snapshots: [] });
  const loaded = loadPersisted();
  assert.equal(loaded.links['user-1'], 'Wick#aim');
  assert.equal(hydrateLinksFromDisk(), 1);
  clearUserState('user-1');
  assert.equal(loadPersisted().links['user-1'], undefined, 'unlink must remove the persisted link');
});

test('snapshot share token is created once and preserved across saves', () => {
  clearSnapshotsForTests();
  const base = { riotId: 'DEMO#1234', res: {}, report: {}, advanced: null, plan: { insights: [] } };
  const first = saveSnapshot(base);
  assert.ok(first.shareToken && first.shareToken.length === 32);
  const second = saveSnapshot({ ...base, html: '<html>cached</html>' });
  assert.equal(second.shareToken, first.shareToken);
  assert.equal(getSnapshot('demo#1234')?.shareToken, first.shareToken);
});

test('persisted snapshots hydrate after a simulated restart', () => {
  clearSnapshotsForTests();
  assert.equal(getSnapshot('DEMO#1234'), undefined);
  const restored = hydrateSnapshotsFromDisk();
  assert.ok(restored >= 1, `expected at least 1 restored snapshot, got ${restored}`);
  assert.ok(getSnapshot('DEMO#1234')?.shareToken);
});

test('guild allowlist blocks unlisted guilds but allows DMs and listed guilds', () => {
  const client = { user: { id: 'bot-1' } };
  const base = {
    author: { bot: false, id: 'u1' },
    channel: { isDMBased: () => false },
    mentions: { users: { has: () => true }, repliedUser: null }
  };
  assert.equal(shouldRespondMessage({ ...base, guildId: 'other-guild' }, client), false);
  assert.equal(shouldRespondMessage({ ...base, guildId: 'allowed-guild' }, client), true);
  assert.equal(
    shouldRespondMessage({ ...base, guildId: null, channel: { isDMBased: () => true } }, client),
    true,
    'DMs bypass the guild allowlist'
  );
});

test('per-guild pull budget allows then blocks inside the window', () => {
  const now = Date.now();
  // budget is per-guild rolling hour; use a fresh guild id
  const guild = `budget-guild-${now}`;
  assert.equal(guildBudgetAllows(guild, now), true);
  assert.equal(guildBudgetAllows(null, now), true, 'DMs have no guild budget');
  for (let i = 0; i < 200; i += 1) recordGuildPull(guild, now);
  assert.equal(guildBudgetAllows(guild, now), false, '200 pulls in the window exceeds the default hourly budget');
  assert.equal(guildBudgetAllows(guild, now + 61 * 60 * 1000), true, 'window slides after an hour');
});

test('settings, glossary, and unlink intents respond without a network pull', async () => {
  const user = `settings-user-${Date.now()}`;
  const set = await handleTextForTests(user, 'set matches 7');
  assert.match(set.join(' '), /pull 7 games by default/);

  const glossary = await handleTextForTests(user, 'glossary');
  assert.ok(glossary.length > 0);

  const aiOff = await handleTextForTests(user, 'ai off');
  assert.match(aiOff.join(' '), /deterministic cards/);

  const unlink = await handleTextForTests(user, 'unlink');
  assert.match(unlink.join(' '), /forgotten/);

  const after = await handleTextForTests(user, 'coach me');
  assert.match(after.join(' '), /haven't got your games yet|link/i);
});

test('compare parsing finds both ids', () => {
  const ids = parseAllRiotIds('compare Wick#aim vs Saber#Gold');
  assert.deepEqual(
    ids.map((i) => i.raw),
    ['Wick#aim', 'Saber#Gold']
  );
});

test('parser reports premade party size from party_id', () => {
  const raw = F.matchFixture('v4-draw.json');
  const detail = parseV4Match(raw, F.storedFromV4(raw), F.WICK, F.mapMeta('Ascent'));
  // TORUK MACTO shares Wick's party_id in this fixture.
  assert.equal(detail.partySize, 2);
});
