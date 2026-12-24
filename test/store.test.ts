import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store/memory.ts';
import { DynamoStore } from '../src/store/dynamo.ts';
import { addPlayer, addSign, nowSeconds, type Store } from '../src/store/store.ts';
import { FakeDynamo } from './support/fake-dynamo.ts';
import { ada, ben, sign, way } from './support/fixtures.ts';

const kinds: [string, () => Store][] = [
  ['MemoryStore', () => new MemoryStore()],
  ['DynamoStore', () => new DynamoStore('test-table', new FakeDynamo('test-table'))]
];

for (const [name, make] of kinds) {
  describe(name, () => {
    test("a merged sign's slug moves to the kept sign once, and outlives the dropped sign", async () => {
      const store = make();
      await addSign(store, sign({ id: 'S1', title: 'Keep' }));
      await addSign(store, sign({ id: 'S2', title: 'Drop' }));
      assert.deepEqual(await store.slugHolder('drop'), { signId: 'S2' });
      assert.equal(await store.moveSlug('drop', 'S3', 'S1'), false, 'only from the sign holding it');
      assert.equal(await store.moveSlug('drop', 'S2', 'S1'), true);
      assert.equal(await store.moveSlug('drop', 'S2', 'S1'), true, 'a re-run finds it done');
      await store.deleteSign('S2');
      assert.deepEqual(await store.slugHolder('drop'), { signId: 'S1', movedFrom: 'S2' });
      assert.equal(await store.claimSlug('drop', 'S9'), false, 'a new sign never takes it');
      assert.equal(await store.slugHolder('nothing'), undefined);
    });

    test('signs round-trip and list', async () => {
      const store = make();
      const a = sign({ id: 'S1', title: 'One' });
      await store.putSign(a);
      await store.putSign(sign({ id: 'S2', title: 'Two' }));
      assert.deepEqual(await store.getSign('S1'), a);
      assert.equal((await store.allSigns()).length, 2);
      assert.equal(await store.getSign('nope'), undefined);
    });

    test('newsletter tags are kept on the player, and sessions list with where they signed in', async () => {
      const store = make();
      await addPlayer(store, ada);
      await store.setNewsletterTags(ada.id, ['app', 'quiz']);
      assert.deepEqual((await store.getPlayer(ada.id))?.newsletterTags, ['app', 'quiz']);
      await store.setNewsletterTags('nobody', ['app']);
      assert.equal(await store.getPlayer('nobody'), undefined, 'a player who is gone stays gone');
      const base = { playerId: ada.id, createdAt: '2026-11-12T00:00:00.000Z', lastUsedAt: '2026-11-12T00:00:00.000Z' };
      await store.putSession({ ...base, secretHash: 'a', via: 'quiz', expiresAt: nowSeconds() + 60 });
      await store.putSession({ ...base, secretHash: 'b', expiresAt: nowSeconds() + 60 });
      await store.putSession({ ...base, secretHash: 'c', via: 'app', expiresAt: nowSeconds() - 1 });
      const sessions = await store.sessionsOf(ada.id);
      assert.deepEqual(sessions.map((x) => [x.secretHash, x.via]).sort(), [
        ['a', 'quiz'],
        ['b', undefined]
      ]);
    });

    test('a profile photo is set, replaced and removed, and says what it replaced', async () => {
      const store = make();
      await addPlayer(store, ada);
      assert.deepEqual(await store.setAvatar(ada.id, 'p1'), { previous: undefined });
      assert.equal((await store.getPlayer(ada.id))?.avatar, 'p1');
      assert.deepEqual(await store.setAvatar(ada.id, 'p2'), { previous: 'p1' });
      assert.deepEqual(await store.setAvatar(ada.id, null), { previous: 'p2' });
      assert.equal((await store.getPlayer(ada.id))?.avatar, undefined);
      assert.equal((await store.getPlayer(ada.id))?.name, 'Ada');
      assert.equal(await store.setAvatar('nobody', 'p3'), false);
    });

    test('a slug is freed only by the sign holding it', async () => {
      const store = make();
      assert.equal(await store.claimSlug('exit-7', 'S1'), true);
      await store.releaseSlug('exit-7', 'S2');
      assert.equal(await store.claimSlug('exit-7', 'S2'), false);
      await store.releaseSlug('exit-7', 'S1');
      assert.equal(await store.claimSlug('exit-7', 'S2'), true);
    });

    test('ways list oldest first, and go with their sign', async () => {
      const store = make();
      await store.putSign(sign({ id: 'S1', title: 'One' }));
      await store.putWay(way('S1', { id: 'w2', createdAt: '2026-02-02T00:00:00.000Z' }));
      await store.putWay(way('S1', { id: 'w1', createdAt: '2026-02-01T00:00:00.000Z' }));
      assert.deepEqual(
        (await store.listWays('S1')).map((w) => w.id),
        ['w1', 'w2']
      );
      await store.deleteSign('S1');
      assert.equal(await store.getSign('S1'), undefined);
      assert.deepEqual(await store.listWays('S1'), []);
    });

    test('players and email lookup', async () => {
      const store = make();
      await addPlayer(store, ada);
      await addPlayer(store, ben);
      assert.deepEqual(await store.getPlayer(ada.id), ada);
      assert.equal((await store.allPlayers()).length, 2);
      assert.equal(await store.playerIdForEmail('  ADA@example.com '), ada.id);
      assert.equal(await store.playerIdForEmail('ben@example.com'), undefined);
      await store.deletePlayer(ada.id);
      assert.equal(await store.getPlayer(ada.id), undefined);
      assert.equal(await store.playerIdForEmail('ada@example.com'), undefined);
      assert.ok(await store.getPlayer(ben.id));
    });

    test('an email and a handle belong to the first player to claim them', async () => {
      const store = make();
      assert.equal(await store.claimEmail('Same@example.com', 'P1'), 'P1');
      assert.equal(await store.claimEmail('same@example.com', 'P2'), 'P1');
      assert.equal(await store.claimEmail('same@example.com', 'P1'), 'P1');
      assert.equal(await store.claimHandle('ada', 'P1'), true);
      assert.equal(await store.claimHandle('ada', 'P2'), false);
      await store.releaseHandle('ada', 'P2');
      assert.equal(await store.claimHandle('ada', 'P2'), false, 'only the holder can free a handle');
      await store.releaseHandle('ada', 'P1');
      assert.equal(await store.claimHandle('ada', 'P2'), true);
    });

    test("deleting a player frees their email and handle, and no one else's", async () => {
      const store = make();
      await addPlayer(store, ada);
      await store.putPlayer({ ...ben, email: ada.email, handle: 'loser' });
      await store.deletePlayer(ben.id);
      assert.equal(await store.playerIdForEmail(ada.email!), ada.id);
      assert.equal(await store.claimHandle(ada.handle, ben.id), false);
      await store.deletePlayer(ada.id);
      assert.equal(await store.playerIdForEmail(ada.email!), undefined);
      assert.equal(await store.claimHandle(ada.handle, ben.id), true);
    });

    test('updatePlayer changes fields in place, and only an unnamed player when asked', async () => {
      const store = make();
      await addPlayer(store, { ...ben, name: '', bio: 'Old.' });
      assert.equal(await store.updatePlayer(ben.id, { name: 'Ben', handle: 'ben-2' }, true), true);
      assert.equal(await store.updatePlayer(ben.id, { name: 'Benjamin', handle: 'nope' }, true), false);
      assert.equal(await store.updatePlayer(ben.id, { bio: null }), true);
      const after = (await store.getPlayer(ben.id))!;
      assert.equal(after.name, 'Ben');
      assert.equal(after.handle, 'ben-2');
      assert.equal(after.bio, undefined);
      assert.equal(after.email, ben.email);
      assert.equal(await store.updatePlayer('nobody', { name: 'X' }), false);
    });

    test('a login is used once, and wrong codes count until it is gone', async () => {
      const store = make();
      const now = nowSeconds();
      const login = {
        id: 'L1',
        email: 'a@example.com',
        tokenHash: 't',
        codeHash: 'c',
        attempts: 0,
        createdAt: '2026-02-01T00:00:00.000Z',
        expiresAt: now + 60
      };
      await store.putLogin(login);
      assert.equal(await store.addLoginAttempt('L1', 3), 1);
      assert.equal(await store.addLoginAttempt('L1', 3), 2);
      // Tries arriving together never pass the cap: one gets the last, the rest get none.
      const last = await Promise.all([1, 2, 3, 4].map(() => store.addLoginAttempt('L1', 3)));
      assert.deepEqual(
        last.filter((n) => n !== undefined),
        [3]
      );
      assert.equal((await store.getLogin('L1'))?.attempts, 3);
      const both = await Promise.all([store.consumeLogin('L1'), store.consumeLogin('L1')]);
      assert.deepEqual(both.sort(), [false, true]);
      assert.equal(await store.addLoginAttempt('L1', 9), undefined, 'a wrong code never brings a used login back');
      assert.equal(await store.getLogin('L1'), undefined);
      await store.putLogin({ ...login, id: 'L2', expiresAt: now - 1 });
      assert.equal(await store.consumeLogin('L2'), false);
      assert.equal(await store.addLoginAttempt('L2', 9), undefined);
    });

    test('updateSign changes only the fields given, and null removes one', async () => {
      const store = make();
      const a = sign({ id: 'S1', title: 'One' });
      await store.putSign(a);
      assert.equal(
        await store.updateSign('S1', { visibility: 'hidden', moderation: { note: 'No.', at: a.postedAt } }),
        true
      );
      assert.equal(await store.updateSign('S1', { wayCount: 0, firstWay: null }), true);
      const after = (await store.getSign('S1'))!;
      const expected = { ...a, visibility: 'hidden', moderation: { note: 'No.', at: a.postedAt }, wayCount: 0 };
      delete expected.firstWay;
      assert.deepEqual(after, expected);
      assert.equal('firstWay' in after, false);
      assert.equal(await store.updateSign('S1', { moderation: null }), true);
      assert.equal((await store.getSign('S1'))!.moderation, undefined);
      assert.equal(await store.updateSign('nope', { wayCount: 1 }), false);
    });

    test('a slug belongs to the first sign to claim it until that sign is deleted', async () => {
      const store = make();
      await addSign(store, sign({ id: 'S1', title: 'One' }));
      assert.equal(await store.claimSlug('one', 'S2'), false);
      assert.equal(await store.claimSlug('one', 'S1'), true);
      await store.deleteSign('S1');
      assert.equal(await store.claimSlug('one', 'S2'), true);
    });

    test('uploads, reports, blocks and post keys', async () => {
      const store = make();
      const now = nowSeconds();
      const upload = { playerId: ada.id, photoId: 'p1', width: 4, height: 3, createdAt: 'x', expiresAt: now + 60 };
      await store.putUpload(upload);
      await store.putUpload({ ...upload, photoId: 'old', expiresAt: now - 1 });
      assert.deepEqual(await store.getUpload(ada.id, 'p1'), upload);
      assert.equal(await store.getUpload(ada.id, 'old'), undefined);
      await store.deleteUpload(ada.id, 'p1');
      assert.equal(await store.getUpload(ada.id, 'p1'), undefined);

      const report = {
        signId: 'S1',
        playerId: ben.id,
        reason: 'Spam',
        outcome: 'kept' as const,
        note: 'Fine.',
        createdAt: 'x'
      };
      await store.putSign(sign({ id: 'S1', title: 'One' }));
      await store.putReport(report);
      assert.deepEqual(await store.getReport('S1', ben.id), report);
      await store.deleteSign('S1');
      assert.equal(await store.getReport('S1', ben.id), undefined, 'reports go with their sign');

      await store.putBlock({ playerId: ada.id, blockedId: ben.id, createdAt: 'x' });
      assert.deepEqual(
        (await store.listBlocks(ada.id)).map((b) => b.blockedId),
        [ben.id]
      );
      assert.deepEqual(await store.listBlocks(ben.id), []);
      await store.deleteBlock(ada.id, ben.id);
      assert.deepEqual(await store.listBlocks(ada.id), []);

      const told = { playerId: ada.id, reporterId: ben.id, reason: 'Rude bio', createdAt: 'x' };
      assert.equal(await store.putPlayerReport(told), true);
      assert.equal(await store.putPlayerReport({ ...told, reason: 'Again' }), false, 'one per reporter per player');
      assert.deepEqual(await store.getPlayerReport(ada.id, ben.id), told);
      assert.equal(await store.getPlayerReport(ben.id, ada.id), undefined);
      await store.deletePlayerReport(ada.id, ben.id);
      assert.equal(await store.getPlayerReport(ada.id, ben.id), undefined);

      assert.equal(await store.claimPost(ada.id, 'key', 'S1', 60), undefined);
      assert.equal(await store.claimPost(ada.id, 'key', 'S2', 60), 'S1');
      assert.equal(await store.claimPost(ben.id, 'key', 'S3', 60), undefined, 'keys are per player');
      await store.releasePost(ada.id, 'key');
      assert.equal(await store.claimPost(ada.id, 'key', 'S4', 60), undefined);
      assert.equal(await store.claimPost(ada.id, 'gone', 'S5', -1), undefined);
      assert.equal(await store.claimPost(ada.id, 'gone', 'S6', 60), undefined, 'an expired key can be claimed again');
    });

    test('deleting a player clears what is kept under them', async () => {
      const store = make();
      await addPlayer(store, ada);
      const now = nowSeconds();
      await store.putUpload({
        playerId: ada.id,
        photoId: 'p1',
        width: 4,
        height: 3,
        createdAt: 'x',
        expiresAt: now + 60
      });
      await store.putBlock({ playerId: ada.id, blockedId: ben.id, createdAt: 'x' });
      await store.claimPost(ada.id, 'key', 'S1', 60);
      await store.putPlayerReport({ playerId: ada.id, reporterId: ben.id, reason: 'Rude', createdAt: 'x' });
      await store.deletePlayer(ada.id);
      assert.equal(await store.getPlayerReport(ada.id, ben.id), undefined, 'reports of them go with them');
      assert.equal(await store.getUpload(ada.id, 'p1'), undefined);
      assert.deepEqual(await store.listBlocks(ada.id), []);
      assert.equal(await store.claimPost(ada.id, 'key', 'S2', 60), undefined);
    });

    test('a way can be deleted on its own', async () => {
      const store = make();
      const first = way('S1', { id: 'w1', createdAt: '2026-02-01T00:00:00.000Z' });
      await store.putWay(first);
      await store.putWay(way('S1', { id: 'w2', createdAt: '2026-02-02T00:00:00.000Z' }));
      await store.deleteWay(first);
      assert.deepEqual(
        (await store.listWays('S1')).map((w) => w.id),
        ['w2']
      );
    });

    test('a way’s math is held by one way on its sign until that way goes', async () => {
      const store = make();
      const first = way('S1', { id: 'w1' });
      assert.equal(await store.claimWay('S1', first.text, 'w1'), true);
      assert.equal(await store.claimWay('S1', first.text, 'w1'), true, 'the same way again');
      assert.equal(await store.claimWay('S1', first.text, 'w2'), false);
      assert.equal(await store.claimWay('S2', first.text, 'w3'), true, 'another sign');
      await store.putWay(first);
      await store.deleteWay(first);
      assert.equal(await store.claimWay('S1', first.text, 'w2'), true);
      await store.putSign(sign({ id: 'S2', title: 'Two' }));
      await store.deleteSign('S2');
      assert.equal(await store.claimWay('S2', first.text, 'w4'), true, 'gone with its sign');
    });

    test('a way is added with its math, its count and the first way, or not at all', async () => {
      const store = make();
      await store.putSign(sign({ id: 'S1', title: 'One', wayCount: 0 }));
      const first = way('S1', { id: 'w1', playerId: ada.id, createdAt: '2026-02-01T00:00:00.000Z' });
      assert.equal(await store.addWay(first), 'added');
      assert.equal(await store.addWay({ ...first, id: 'w2' }), 'taken');
      const turned = { ...first, id: 'w2', text: '12 + 7 = 19' };
      assert.equal(await store.addWay(turned), 'reordered', 'the same way in another order');
      const other = way('S1', {
        id: 'w3',
        playerId: ben.id,
        text: '19 − 12 = 7',
        value: '7',
        createdAt: '2026-02-02T00:00:00.000Z'
      });
      assert.equal(await store.addWay(other), 'added');
      const s = (await store.getSign('S1'))!;
      assert.equal(s.wayCount, 2);
      assert.deepEqual(s.firstWay, { text: first.text, value: first.value, playerId: ada.id });
      assert.deepEqual(
        (await store.listWays('S1')).map((w) => w.id),
        ['w1', 'w3']
      );
      await store.deleteWay(first);
      assert.equal(await store.addWay(turned), 'added', 'free again once its way goes');
      assert.equal(await store.addWay(way('gone', { id: 'w4' })), 'gone');
      assert.equal(await store.getSign('gone'), undefined, 'a deleted sign isn’t made again');
      assert.deepEqual(await store.listWays('gone'), []);
      assert.equal(await store.claimWay('gone', first.text, 'w5'), true, 'nor its math held');
    });

    test('a co-find is kept once, only while its way is there, and goes with its sign', async () => {
      const store = make();
      await store.putSign(sign({ id: 'S1', title: 'One', wayCount: 0 }));
      const theWay = way('S1', { id: 'w1', playerId: ada.id });
      const coFind = {
        signId: 'S1',
        wayId: 'w1',
        playerId: ben.id,
        createdAt: '2026-02-02T00:00:00.000Z',
        via: 'app' as const
      };
      await store.putPlayer(ben);
      assert.equal(await store.addCoFind(coFind, theWay), 'gone', 'not before the way is there');
      assert.equal(await store.addWay(theWay), 'added');
      assert.equal(await store.addCoFind(coFind, theWay), 'added');
      assert.equal(await store.addCoFind({ ...coFind, createdAt: '2026-02-03T00:00:00.000Z' }, theWay), 'already');
      const earlier = { ...coFind, playerId: ada.id, createdAt: '2026-02-01T00:00:00.000Z' };
      assert.equal(await store.addCoFind(earlier, theWay), 'gone', 'not for a player who isn’t there');
      await store.putPlayer(ada);
      assert.equal(await store.addCoFind(earlier, theWay), 'added');
      assert.deepEqual(await store.listCoFinds('S1'), [earlier, coFind]);
      assert.deepEqual(await store.listWays('S1'), [theWay], 'not a way');
      await store.deleteCoFind(earlier);
      assert.deepEqual(await store.listCoFinds('S1'), [coFind]);
      await store.deleteSign('S1');
      assert.deepEqual(await store.listCoFinds('S1'), []);
    });

    test('an upload is taken by one post, and given back if that post fails', async () => {
      const store = make();
      const upload = {
        playerId: ada.id,
        photoId: 'p1',
        width: 10,
        height: 10,
        createdAt: 'x',
        expiresAt: nowSeconds() + 60
      };
      await store.putUpload(upload);
      assert.equal(await store.claimUpload(ada.id, 'p1', 'S1'), true);
      assert.equal(await store.claimUpload(ada.id, 'p1', 'S2'), false);
      await store.releaseUpload(ada.id, 'p1', 'S2');
      assert.equal(await store.claimUpload(ada.id, 'p1', 'S2'), false, 'only its taker gives it back');
      await store.releaseUpload(ada.id, 'p1', 'S1');
      assert.equal(await store.claimUpload(ada.id, 'p1', 'S2'), true);
      assert.equal(await store.claimUpload(ada.id, 'p9', 'S1'), false, 'no such upload');
      await store.putUpload({ ...upload, photoId: 'old', expiresAt: nowSeconds() - 1 });
      assert.equal(await store.claimUpload(ada.id, 'old', 'S1'), false, 'expired');
    });

    test('a lease is one holder’s until it ends or expires', async () => {
      const store = make();
      assert.equal(await store.lease('report:S1', 'ada', 60), true);
      assert.equal(await store.lease('report:S1', 'ben', 60), false);
      assert.equal(await store.lease('report:S1', 'ada', 60), true, 'its holder can take it again');
      await store.endLease('report:S1', 'ben');
      assert.equal(await store.lease('report:S1', 'ben', 60), false, 'only its holder ends it');
      await store.endLease('report:S1', 'ada');
      assert.equal(await store.lease('report:S1', 'ben', 0), true);
      assert.equal(await store.lease('report:S1', 'cy', 60), true, 'an expired lease is free');
    });

    test('logins and sessions read back until they expire', async () => {
      const store = make();
      const now = nowSeconds();
      const login = {
        id: 'L1',
        email: 'ada@example.com',
        tokenHash: 't',
        codeHash: 'c',
        attempts: 0,
        createdAt: '2026-02-01T00:00:00.000Z',
        expiresAt: now + 60
      };
      await store.putLogin(login);
      assert.deepEqual(await store.getLogin('L1'), login);
      await store.putLogin({ ...login, id: 'L2', expiresAt: now - 1 });
      assert.equal(await store.getLogin('L2'), undefined);
      await store.deleteLogin('L1');
      assert.equal(await store.getLogin('L1'), undefined);

      const session = {
        playerId: ada.id,
        secretHash: 'h',
        createdAt: login.createdAt,
        lastUsedAt: login.createdAt,
        expiresAt: now + 60
      };
      await store.putSession(session);
      assert.deepEqual(await store.getSession(ada.id, 'h'), session);
      assert.equal(await store.getSession(ada.id, 'other'), undefined);
      await store.putSession({ ...session, secretHash: 'old', expiresAt: now - 1 });
      assert.equal(await store.getSession(ada.id, 'old'), undefined);
      await store.deleteSession(ada.id, 'h');
      assert.equal(await store.getSession(ada.id, 'h'), undefined);
    });

    test('bump counts within a window and starts again in the next', async () => {
      const store = make();
      const start = Math.floor(nowSeconds() / 3600) * 3600;
      assert.equal(await store.bump('k', 3600, start + 1), 1);
      assert.equal(await store.bump('k', 3600, start + 2), 2);
      assert.equal(await store.bump('other', 3600, start + 2), 1);
      assert.equal(await store.bump('k', 3600, start + 3601), 1);
    });
  });
}

test('DynamoStore keys follow the documented layout', async () => {
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  await store.putSign(sign({ id: 'S1', title: 'One' }));
  await store.putWay(way('S1', { id: 'w1' }));
  await addPlayer(store, ada);
  const puts = fake.sent.filter((s) => s.command === 'PutCommand').map((s) => s.input.Item as Record<string, string>);
  assert.deepEqual(
    puts.map((i) => [i.pk.replace(/[0-9a-f]{64}/, '<hash>'), i.sk, i.kind]),
    [
      ['SIGNS', 'SIGN#S1', 'sign'],
      ['SIGN#S1', 'WAY#2026-01-10T12:00:00.000Z#w1', 'way'],
      [`HANDLE#${ada.handle}`, 'HANDLE', 'handle'],
      ['EMAIL#<hash>', 'EMAIL', 'email'],
      ['PLAYERS', `PLAYER#${ada.id}`, 'player']
    ]
  );
  assert.ok(!JSON.stringify(puts[3]).includes('ada@example.com'), 'the email index holds a hash, not the address');
});

test('DynamoStore reads the lists the cached pages are drawn from as they were just written', async () => {
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  await store.allSigns();
  await store.allPlayers();
  assert.deepEqual(
    fake.sent.map((s) => [s.command, s.input.ConsistentRead]),
    [
      ['QueryCommand', true],
      ['QueryCommand', true]
    ]
  );
});

test('DynamoStore adds a way in one transaction of the documented shape', async () => {
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  await store.putSign(sign({ id: 'S1', title: 'One' }));
  await store.addWay(way('S1', { id: 'w1' }));
  const sent = fake.sent.at(-1)!;
  assert.equal(sent.command, 'TransactWriteCommand');
  const items = sent.input.TransactItems as Record<string, Record<string, unknown>>[];
  assert.deepEqual(
    items.map((i) => Object.keys(i)[0]),
    ['Put', 'Put', 'Put', 'Update']
  );
  const [math, same, row, count] = items.map((i) => Object.values(i)[0]);
  assert.match(String((math.Item as Record<string, string>).sk), /^MATH#[0-9a-f]{64}$/);
  assert.equal(math.ConditionExpression, 'attribute_not_exists(pk) OR wayId = :id');
  assert.match(String((same.Item as Record<string, string>).sk), /^SAME#[0-9a-f]{64}$/);
  assert.equal(same.ConditionExpression, 'attribute_not_exists(pk) OR wayId = :id');
  assert.equal((row.Item as Record<string, string>).sk, 'WAY#2026-01-10T12:00:00.000Z#w1');
  assert.deepEqual(count.Key, { pk: 'SIGNS', sk: 'SIGN#S1' });
  assert.equal(count.UpdateExpression, 'ADD wayCount :one SET firstWay = if_not_exists(firstWay,:first)');
  assert.equal(count.ConditionExpression, 'attribute_exists(pk)');
  for (const i of items) assert.equal(Object.values(i)[0].TableName, 'test-table');
});

test('DynamoStore leaves no co-find behind when one is added while its sign is deleted', async () => {
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  await store.putSign(sign({ id: 'S1', title: 'One' }));
  await store.putPlayer(ben);
  const w = way('S1', { id: 'w1' });
  await store.putWay(w);
  // Right after the deletion reads the partition, a solve credits Ben on the way still there.
  const send = fake.send.bind(fake);
  let raced: string | undefined;
  fake.send = async (command: object) => {
    const answer = await send(command);
    const { constructor, input } = command as { constructor: { name: string }; input: Record<string, unknown> };
    if (raced === undefined && constructor.name === 'QueryCommand' && input.KeyConditionExpression === 'pk = :pk') {
      raced = await store.addCoFind(
        { signId: 'S1', wayId: 'w1', playerId: ben.id, createdAt: '2026-01-11T00:00:00.000Z', via: 'app' },
        w
      );
    }
    return answer;
  };
  await store.deleteSign('S1');
  assert.equal(raced, 'added');
  assert.deepEqual(await store.listCoFinds('S1'), []);
  assert.deepEqual(await store.listWays('S1'), []);
});

test('DynamoStore adds a co-find in one transaction that checks its way and player are still there', async () => {
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  await store.putPlayer(ben);
  const w = way('S1', { id: 'w1' });
  await store.putWay(w);
  const coFind = {
    signId: 'S1',
    wayId: 'w1',
    playerId: ben.id,
    createdAt: '2026-01-11T00:00:00.000Z',
    via: 'app' as const
  };
  assert.equal(await store.addCoFind(coFind, w), 'added');
  const sent = fake.sent.at(-1)!;
  assert.equal(sent.command, 'TransactWriteCommand');
  const items = sent.input.TransactItems as Record<string, Record<string, unknown>>[];
  assert.deepEqual(
    items.map((i) => Object.keys(i)[0]),
    ['Put', 'ConditionCheck', 'ConditionCheck']
  );
  const [row, check, player] = items.map((i) => Object.values(i)[0]);
  assert.deepEqual(row.Item, { pk: 'SIGN#S1', sk: `ALSO#w1#${ben.id}`, kind: 'also', ...coFind });
  assert.equal(row.ConditionExpression, 'attribute_not_exists(pk)');
  assert.deepEqual(check.Key, { pk: 'SIGN#S1', sk: 'WAY#2026-01-10T12:00:00.000Z#w1' });
  assert.equal(check.ConditionExpression, 'attribute_exists(pk)');
  assert.deepEqual(player.Key, { pk: 'PLAYERS', sk: `PLAYER#${ben.id}` });
  assert.equal(player.ConditionExpression, 'attribute_exists(pk)');
  await store.deletePlayer(ben.id);
  assert.equal(await store.addCoFind({ ...coFind, wayId: 'w1' }, w), 'already', 'the row is checked first');
  await store.deleteCoFind(coFind);
  assert.equal(await store.addCoFind(coFind, w), 'gone', 'nothing credits a deleted player');
});

test('DynamoStore: a SAME row written before the identities still holds its way, and deleting the way frees it', async () => {
  const { PutCommand, GetCommand } = await import('@aws-sdk/lib-dynamodb');
  const { orderOnlyKey } = await import('../src/domain/equation.ts');
  const { addWay, solveSign, REORDERED } = await import('../src/posting/posting.ts');
  const { wayHash, sameWayHash } = await import('../src/store/store.ts');
  const fake = new FakeDynamo('test-table');
  const store = new DynamoStore('test-table', fake);
  const s = sign({
    id: 'S1',
    title: 'One',
    numbers: ['2', '3', '5'].map((value) => ({ value, text: value })),
    firstWay: { text: '2! + 3 = 5', value: '5', playerId: ada.id }
  });
  await store.putSign(s);
  await addPlayer(store, ada);
  await addPlayer(store, ben);
  // The way as it was written before 2026-11-12: its row, its math, and its SAME row under the old key.
  const old = way('S1', { id: 'w-old', text: '2! + 3 = 5', value: '5', numbers: ['2', '3', '5'] });
  await store.putWay(old);
  assert.ok(await store.claimWay('S1', old.text, old.id));
  const oldHash = wayHash(orderOnlyKey(old.text)!);
  assert.notEqual(oldHash, sameWayHash(old.text), 'the old key and today’s differ for this way');
  await fake.send(
    new PutCommand({
      TableName: 'test-table',
      Item: { pk: 'SIGN#S1', sk: `SAME#${oldHash}`, kind: 'same', wayId: old.id }
    })
  );
  const deps = { store } as unknown as Parameters<typeof addWay>[0];
  // Its twin is refused, by addWay and by solving alike, without writing anything.
  await assert.rejects(addWay(deps, ben, s, { text: '3 + 2 = 5' }), { code: 'conflict', message: REORDERED });
  await assert.rejects(solveSign(deps, ben, s, { text: '5 = 2 + 3' }, 'app'), { code: 'conflict', message: REORDERED });
  assert.deepEqual(
    (await store.listWays('S1')).map((w) => w.id),
    ['w-old']
  );
  // Deleting the way frees its old row as well as today's.
  await store.deleteWay(old);
  const row = await fake.send(
    new GetCommand({ TableName: 'test-table', Key: { pk: 'SIGN#S1', sk: `SAME#${oldHash}` } })
  );
  assert.equal(row.Item, undefined);
  assert.equal(
    await store.addWay(way('S1', { id: 'w-new', text: '2 + 3 = 5', value: '5', numbers: ['2', '3', '5'] })),
    'added'
  );
});
