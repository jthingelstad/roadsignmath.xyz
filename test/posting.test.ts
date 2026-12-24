import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createApp } from '../src/api/app.ts';
import { LIMITS } from '../src/api/contract.ts';
import type { Player } from '../src/domain/types.ts';
import { MemoryMailer } from '../src/mail/mailer.ts';
import { MemoryPhotoStore } from '../src/photos.ts';
import { MemoryStore } from '../src/store/memory.ts';
import { leftOutMessage, REORDERED, YOURS } from '../src/posting/posting.ts';
import { addPlayer, nowSeconds } from '../src/store/store.ts';
import { ada, ben, sign } from './support/fixtures.ts';
import { ScriptedModerator } from './support/moderator.ts';

// oxlint-disable-next-line no-explicit-any -- test bodies are read loosely
type Json = Record<string, any>;

const cy: Player = {
  id: '01JCCCCCCCCCCCCCCCCCCCCCCC',
  handle: 'cy',
  name: 'Cy',
  avatarColor: '#B01C33',
  createdAt: '2026-01-03T00:00:00.000Z'
};

const photo = (color = '#f2b300') =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: color } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'a camera' } })
    .toBuffer();

async function setup() {
  const store = new MemoryStore();
  const photos = new MemoryPhotoStore();
  const moderator = new ScriptedModerator();
  const app = createApp({
    store,
    urls: { site: 'https://example.test' },
    mailer: new MemoryMailer(),
    photos,
    moderator,
    clientIp: () => '192.0.2.1'
  });
  const tokens: Record<string, string> = {};
  for (const player of [ada, ben, cy]) {
    await addPlayer(store, player);
    const secret = player.handle.padEnd(43, 'x');
    await store.putSession({
      playerId: player.id,
      secretHash: createHash('sha256').update(secret).digest('hex'),
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: new Date().toISOString(),
      expiresAt: nowSeconds() + 3600
    });
    tokens[player.handle] = `rsm_${player.id}_${secret}`;
  }
  const call = async (
    method: string,
    path: string,
    options: { as?: string; body?: unknown; raw?: Buffer; type?: string; headers?: Record<string, string> } = {}
  ) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.as) headers.authorization = `Bearer ${tokens[options.as]}`;
    let body: Uint8Array | string | undefined;
    if (options.raw) {
      headers['content-type'] = options.type ?? 'image/jpeg';
      body = new Uint8Array(options.raw);
    } else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const res = await app.request(`/api/v1${path}`, { method, headers, body });
    const bytes = Buffer.from(await res.arrayBuffer());
    const json = res.headers.get('content-type')?.includes('json') && bytes.length > 0;
    return { res, body: (json ? JSON.parse(bytes.toString()) : null) as Json, bytes };
  };
  const upload = async (as = 'ada') => {
    const { res, body } = await call('POST', '/photos', { as, raw: await photo() });
    assert.equal(res.status, 201, JSON.stringify(body));
    return body.id as string;
  };
  const post = async (overrides: Json = {}, as = 'ada', headers?: Record<string, string>) =>
    call('POST', '/signs', {
      as,
      headers,
      body: {
        photo_ids: [await upload(as)],
        title: 'Exit 7',
        numbers: [{ value: '7', text: 'EXIT 7' }, { value: '12' }, { value: '19', box: [0.1, 0.2, 0.3, 0.1] }],
        place: { label: 'Testville, Minnesota', state: 'MN', lat: 44.98, lng: -93.27, approximate: true },
        found_on: '2026-06-01',
        way: '7 + 12 = 19',
        ...overrides
      }
    });
  return { store, photos, moderator, call, upload, post };
}

test('an upload is kept at both sizes without its metadata, for a day', async () => {
  const t = await setup();
  const { res, body } = await t.call('POST', '/photos', { as: 'ada', raw: await photo() });
  assert.equal(res.status, 201);
  assert.match(body.id, /^[0-9a-z]{26}$/);
  assert.deepEqual([body.width, body.height], [64, 48]);
  const large = (await t.photos.get(body.id, 'large', 'upload'))!;
  assert.ok(await t.photos.get(body.id, 'thumb', 'upload'));
  assert.equal((await sharp(large).metadata()).exif, undefined);
  const upload = (await t.store.getUpload(ada.id, body.id))!;
  assert.ok(upload.expiresAt - nowSeconds() <= LIMITS.uploadTtl);
});

test('an upload must be a photo of a kind we take, and not too big', async () => {
  const t = await setup();
  assert.equal((await t.call('POST', '/photos', { raw: await photo() })).res.status, 401);
  const gif = await t.call('POST', '/photos', { as: 'ada', raw: await photo(), type: 'image/gif' });
  assert.equal(gif.res.status, 400);
  const junk = await t.call('POST', '/photos', { as: 'ada', raw: Buffer.from('not a photo') });
  assert.equal(junk.res.status, 400);
  assert.match(junk.body.error.message, /couldn’t be read/);
  const big = await t.call('POST', '/photos', { as: 'ada', raw: Buffer.alloc(LIMITS.photoBytes + 1) });
  assert.equal(big.res.status, 413);
  assert.equal(big.body.error.code, 'too_large');
});

test('a post goes past the moderator, publishes its photos and uses the alt text it wrote', async () => {
  const t = await setup();
  t.moderator.post = { verdict: 'ok', reason: '', alt: ['A green exit sign for Exit 7.'] };
  const { res, body } = await t.post({ caption: 'Seen on the way north.' });
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.slug, 'exit-7');
  assert.equal(body.visibility, 'shown');
  assert.equal(body.moderation_note, null);
  assert.equal(body.photos[0].alt, 'A green exit sign for Exit 7.');
  assert.deepEqual(body.finders, [{ name: 'Ada', handle: 'ada', role: 'found' }]);
  assert.deepEqual(body.first_way, { text: '7 + 12 = 19', tex: '7 + 12 = 19', value: '19' });
  assert.equal(body.ways.length, 1);
  assert.equal(body.ways[0].by.handle, 'ada');
  assert.deepEqual(body.numbers[2].box, [0.1, 0.2, 0.3, 0.1]);

  const seen = t.moderator.posts[0];
  assert.equal(seen.title, 'Exit 7');
  assert.equal(seen.caption, 'Seen on the way north.');
  assert.deepEqual(seen.numbers, ['7', '12', '19']);
  assert.equal(seen.photos.length, 1);

  const id = body.photos[0].id;
  assert.ok(await t.photos.get(id, 'large', 'shown'), 'published');
  assert.equal(await t.photos.get(id, 'large', 'upload'), undefined, 'no longer an upload');
  assert.equal(await t.store.getUpload(ada.id, id), undefined);

  const feed = await t.call('GET', '/signs');
  assert.deepEqual(
    feed.body.signs.map((s: Json) => s.slug),
    ['exit-7']
  );
});

test('a held post is only its poster’s, with the moderator’s note', async () => {
  const t = await setup();
  t.moderator.post = { verdict: 'hold', reason: 'The photo shows something we keep off the map.', alt: [] };
  const { res, body } = await t.post();
  assert.equal(res.status, 201);
  assert.equal(body.visibility, 'held');
  assert.equal(body.moderation_note, 'The photo shows something we keep off the map.');
  assert.equal(body.photos[0].alt, 'Photo of the Exit 7 sign', 'plain alt text when the moderator wrote none');

  assert.equal((await t.call('GET', '/signs')).body.signs.length, 0);
  assert.equal((await t.call('GET', `/signs/${body.id}`)).res.status, 404);
  assert.equal((await t.call('GET', `/signs/${body.id}`, { as: 'ben' })).res.status, 404);
  const mine = await t.call('GET', `/signs/${body.slug}`, { as: 'ada' });
  assert.equal(mine.res.status, 200);
  assert.equal(mine.body.moderation_note, 'The photo shows something we keep off the map.');

  // Its photos never reach the public folder; only Ada can fetch them, through the API.
  const id = body.photos[0].id;
  assert.equal(await t.photos.get(id, 'large', 'shown'), undefined);
  assert.ok(await t.photos.get(id, 'large', 'held'));
  assert.equal(body.photos[0].url, `https://example.test/api/v1/me/photos/${id}/large`);
  const own = await t.call('GET', `/me/photos/${id}/thumb`, { as: 'ada' });
  assert.equal(own.res.status, 200);
  assert.equal(own.res.headers.get('content-type'), 'image/jpeg');
  assert.equal(own.res.headers.get('cache-control'), 'no-store');
  assert.ok(own.bytes.length > 0);
  assert.equal((await t.call('GET', `/me/photos/${id}/large`, { as: 'ben' })).res.status, 404);
  assert.equal((await t.call('GET', `/me/photos/${id}/large`)).res.status, 401);
  assert.equal((await t.call('GET', `/me/photos/${id}/huge`, { as: 'ada' })).res.status, 400);
});

test('when the moderator can’t answer, nothing is posted and the photos wait', async () => {
  const t = await setup();
  t.moderator.post = 'unavailable';
  const photoId = await t.upload();
  const body = {
    photo_ids: [photoId],
    title: 'Exit 7',
    numbers: [{ value: '7' }],
    place: { label: 'Testville' },
    found_on: '2026-06-01'
  };
  const headers = { 'idempotency-key': 'post-key-0001' };
  const first = await t.call('POST', '/signs', { as: 'ada', body, headers });
  assert.equal(first.res.status, 503);
  assert.equal(first.body.error.code, 'unavailable');
  assert.equal((await t.store.allSigns()).length, 0);
  assert.ok(await t.store.getUpload(ada.id, photoId));

  t.moderator.post = { verdict: 'ok', reason: '', alt: [] };
  const again = await t.call('POST', '/signs', { as: 'ada', body, headers });
  assert.equal(again.res.status, 201, 'the key was let go, so the same post can try again');
  assert.equal(again.body.way_count, 0);
  assert.equal(again.body.first_way, null);
});

test('the same post sent twice with one Idempotency-Key makes one sign', async () => {
  const t = await setup();
  const photoId = await t.upload();
  const body = {
    photo_ids: [photoId],
    title: 'Exit 7',
    numbers: [{ value: '7' }],
    place: { label: 'Testville' },
    found_on: '2026-06-01'
  };
  const headers = { 'idempotency-key': 'post-key-0002' };
  const first = await t.call('POST', '/signs', { as: 'ada', body, headers });
  const second = await t.call('POST', '/signs', { as: 'ada', body, headers });
  assert.equal(first.res.status, 201);
  assert.equal(second.res.status, 201);
  assert.equal(second.body.id, first.body.id);
  assert.equal((await t.store.allSigns()).length, 1);
  assert.equal(t.moderator.posts.length, 1);
  const bad = await t.call('POST', '/signs', { as: 'ada', body, headers: { 'idempotency-key': 'short' } });
  assert.equal(bad.res.status, 400);
});

test('two posts at once can’t share an upload', async () => {
  const t = await setup();
  const photoId = await t.upload();
  const body = (title: string) => ({
    photo_ids: [photoId],
    title,
    numbers: [{ value: '7' }],
    place: { label: 'Testville' },
    found_on: '2026-06-01'
  });
  t.moderator.post = { verdict: 'hold', reason: 'Held', alt: [] };
  const answers = await Promise.all([
    t.call('POST', '/signs', { as: 'ada', body: body('One') }),
    t.call('POST', '/signs', { as: 'ada', body: body('Two') })
  ]);
  assert.deepEqual(answers.map((a) => a.res.status).sort(), [201, 409]);
  const signs = await t.store.allSigns();
  assert.equal(signs.length, 1);
  assert.ok(await t.photos.get(photoId, 'large', 'held'));
  assert.equal(await t.photos.get(photoId, 'large', 'shown'), undefined);
});

test('a post that fails after its photos moved puts them back, so it can be sent again', async () => {
  const t = await setup();
  const photoId = await t.upload();
  const body = {
    photo_ids: [photoId],
    title: 'Exit 7',
    numbers: [{ value: '7' }, { value: '12' }, { value: '19' }],
    place: { label: 'Testville' },
    found_on: '2026-06-01',
    way: '7 + 12 = 19'
  };
  const headers = { 'idempotency-key': 'post-key-0003' };
  t.photos.publish = async () => {
    throw new Error('the bucket is down');
  };
  assert.equal((await t.call('POST', '/signs', { as: 'ada', body, headers })).res.status, 500);
  t.photos.publish = MemoryPhotoStore.prototype.publish.bind(t.photos);

  const putWay = t.store.putWay.bind(t.store);
  t.store.putWay = async () => {
    throw new Error('the table is down');
  };
  const failed = await t.call('POST', '/signs', { as: 'ada', body, headers });
  assert.equal(failed.res.status, 500);
  assert.equal((await t.store.allSigns()).length, 0);
  assert.ok(await t.photos.get(photoId, 'large', 'upload'));
  assert.equal(await t.photos.get(photoId, 'large', 'shown'), undefined);

  t.store.putWay = putWay;
  const again = await t.call('POST', '/signs', { as: 'ada', body, headers });
  assert.equal(again.res.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.slug, 'exit-7');
  assert.equal(again.body.way_count, 1);
  assert.ok(await t.photos.get(photoId, 'large', 'shown'));
});

test('a post is made even when clearing its used uploads fails', async () => {
  const t = await setup();
  t.store.deleteUpload = async () => {
    throw new Error('the table is down');
  };
  const { res, body } = await t.post();
  assert.equal(res.status, 201);
  assert.equal((await t.store.allSigns()).length, 1);
  assert.ok(await t.photos.get(body.photos[0].id, 'large', 'shown'));
  const reuse = await t.post({ photo_ids: body.photos.map((p: Json) => p.id), title: 'Again' });
  assert.equal(reuse.res.status, 409, 'its uploads stay taken');
});

test('a sign’s first way is stored before the sign can be seen', async () => {
  const t = await setup();
  const putSign = t.store.putSign.bind(t.store);
  let waysAtPut = -1;
  t.store.putSign = async (sign) => {
    waysAtPut = (await t.store.listWays(sign.id)).length;
    await putSign(sign);
  };
  const { body } = await t.post();
  assert.equal(waysAtPut, 1);
  assert.equal(await t.store.claimWay(body.id, '7 + 12 = 19', 'another'), false, 'its math is held');
});

test('posting needs a name, your own fresh uploads, and true math from the sign', async () => {
  const t = await setup();
  await t.store.updatePlayer(cy.id, { name: '' });
  const nameless = await t.post({}, 'cy');
  assert.equal(nameless.res.status, 400);
  assert.match(nameless.body.error.message, /name/);

  const bensPhoto = await t.upload('ben');
  const notMine = await t.post({ photo_ids: [bensPhoto] });
  assert.equal(notMine.res.status, 400);
  assert.match(notMine.body.error.message, /isn’t one of your uploads/);

  const wrong = await t.post({ way: '7 + 12 = 20' });
  assert.equal(wrong.res.status, 400);
  assert.match(wrong.body.error.message, /Not true/);
  const offSign = await t.post({ way: '7 × 3 = 21' });
  assert.equal(offSign.res.status, 400);
  assert.match(offSign.body.error.message, /3, 21 aren’t on the sign/);

  const cases: Json[] = [
    { title: '' },
    { title: 'x'.repeat(LIMITS.titleMax + 1) },
    { numbers: [] },
    { numbers: [{ value: 'seven' }] },
    { numbers: [{ value: '7', box: [0.9, 0, 0.2, 0.1] }] },
    { place: { label: 'Somewhere', lat: 44 } },
    { place: { label: 'Somewhere', state: 'Minnesota' } },
    { found_on: '2099-01-01' },
    { found_on: '2026-02-30' },
    { finders: [{ handle: 'ada', name: 'Ada' }] },
    { finders: [{ handle: 'nobody' }] },
    { finders: [{ handle: 'ben' }, { handle: 'ben' }] },
    { extra: true }
  ];
  for (const overrides of cases) {
    const { res } = await t.post(overrides);
    assert.equal(res.status, 400, JSON.stringify(overrides));
  }
  assert.equal((await t.store.allSigns()).length, 0);
});

test('finders can be other players and people who don’t play', async () => {
  const t = await setup();
  const { body } = await t.post({
    finders: [
      { handle: 'ben', role: 'spotted' },
      { name: 'Grandma', role: 'found' }
    ]
  });
  assert.deepEqual(body.finders, [
    { name: 'Ben', handle: 'ben', role: 'spotted' },
    { name: 'Grandma', handle: null, role: 'found' }
  ]);
  assert.equal(body.posted_by, 'ada');
  const bens = await t.call('GET', '/players/ben');
  assert.equal(bens.body.sign_count, 1);
});

test('slugs are unique, and never a word a route already uses', async () => {
  const t = await setup();
  assert.equal((await t.post()).body.slug, 'exit-7');
  assert.equal((await t.post()).body.slug, 'exit-7-2');
  const near = await t.post({ title: 'Near' });
  assert.equal(near.body.slug, 'near-2');
  assert.equal((await t.call('GET', '/signs/near-2')).body.title, 'Near');
  assert.equal((await t.post({ title: 'Popular' })).body.slug, 'popular-2');
});

test('another way must be true, from the sign, and new', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const add = (text: string, as = 'ben') => t.call('POST', `/signs/${posted.slug}/ways`, { as, body: { text } });

  const added = await add('19 − 12 = 7');
  assert.equal(added.res.status, 201);
  assert.equal(added.body.way_count, 2);
  assert.deepEqual(added.body.first_way, { text: '7 + 12 = 19', tex: '7 + 12 = 19', value: '19' });
  assert.deepEqual(
    added.body.ways.map((w: Json) => w.by.handle),
    ['ada', 'ben']
  );

  const again = await add('19-12=7', 'cy');
  assert.equal(again.res.status, 409);
  assert.equal(again.body.error.code, 'conflict');
  // The same way in another order: still a conflict, in words the app can end with a full stop.
  for (const text of ['12 + 7 = 19', '19 = 12 + 7', '7 = 19 − 12']) {
    const turned = await add(text, 'cy');
    assert.equal(turned.res.status, 409, text);
    assert.equal(turned.body.error.code, 'conflict');
    assert.equal(turned.body.error.message, REORDERED);
    assert.ok(!REORDERED.endsWith('.'));
  }
  assert.equal((await add('19 − 7 = 12', 'cy')).res.status, 201, 'taking away differently is new');
  assert.equal((await add('7 + 7 = 14')).res.status, 400, 'the sign shows one 7');
  assert.equal((await add('7 + 12')).res.status, 400);
  assert.equal((await t.call('POST', `/signs/${posted.id}/ways`, { body: { text: '7 = 7' } })).res.status, 401);
});

test('a new way uses every number on the sign; ways from before stay', async () => {
  const t = await setup();
  const numbers = ['7', '12', '19', '1'].map((value) => ({ value }));
  const short = await t.post({ numbers });
  assert.equal(short.res.status, 400);
  assert.equal(short.body.error.message, 'Use every number on the sign: 1 is left out');
  assert.equal(short.body.error.message, leftOutMessage(['1']));

  const { body: posted } = await t.post({ numbers, way: '(7 + 12) × 1 = 19' });
  const add = (text: string) => t.call('POST', `/signs/${posted.id}/ways`, { as: 'ben', body: { text } });
  const solve = (text: string, as = 'cy') => t.call('POST', `/signs/${posted.id}/solve`, { as, body: { text } });
  const twoOut = await add('19 − 12 = 7');
  assert.equal(twoOut.res.status, 400);
  assert.match(twoOut.body.error.message, /1 is left out$/);
  assert.equal((await solve('19 − 12 = 7')).res.status, 400);
  assert.equal((await add('(19 − 12) ÷ 1 = 7')).res.status, 201);

  // A way written before the rule stays on the sign, and isn't sent again as found too.
  await t.store.addWay({
    id: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
    signId: posted.id,
    playerId: posted.posted_by?.id ?? (await t.store.allSigns())[0].postedBy,
    text: '7 + 12 = 19',
    value: '19',
    numbers: ['7', '12', '19'],
    createdAt: '2010-01-01T00:00:00.000Z'
  });
  assert.ok((await t.store.listWays(posted.id)).some((w) => w.text === '7 + 12 = 19'));
  const old = await solve('7 + 12 = 19');
  assert.equal(old.res.status, 400);
  assert.equal(old.body.error.message, leftOutMessage(['1']));
});

test('solving a sign: a new way goes on, and one already there credits you on it', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  const solve = (text: string, as: string) => t.call('POST', `/signs/${posted.id}/solve`, { as, body: { text } });

  const first = await solve('7 + 12 = 19', 'ben');
  assert.equal(first.res.status, 200);
  assert.equal(first.body.result, 'new_way');
  assert.equal(first.body.way.text, '7 + 12 = 19');
  assert.equal(first.body.way.by.handle, 'ben');
  assert.deepEqual(first.body.way.also_found_by, []);
  assert.ok(
    first.body.unlocked.some((b: Json) => b.id === 'tag-team'),
    'the first way on an unsolved sign'
  );

  const turned = await solve('12 + 7 = 19', 'cy');
  assert.equal(turned.res.status, 409, 'the same way in another order earns nothing');
  assert.equal(turned.body.error.message, REORDERED);

  const too = await solve('7 + 12 = 19', 'cy');
  assert.equal(too.res.status, 200);
  assert.equal(too.body.result, 'also_found');
  assert.equal(too.body.way.id, first.body.way.id);
  assert.deepEqual(too.body.way.also_found_by, [{ handle: 'cy', name: 'Cy' }]);
  assert.deepEqual(too.body.unlocked, [], 'finding a way already there earns no badge');
  assert.equal(too.body.ways.length, 1);
  assert.equal((await t.store.getSign(posted.id))!.wayCount, 1, 'it isn’t another way');

  const again = await solve('7 + 12 = 19', 'cy');
  assert.equal(again.body.result, 'also_found');
  assert.equal(again.body.way.also_found_by.length, 1, 'once');

  const own = await solve('7 + 12 = 19', 'ben');
  assert.equal(own.res.status, 409);
  assert.equal(own.body.error.message, YOURS);
  assert.ok(!YOURS.endsWith('.'));

  const detail = await t.call('GET', `/signs/${posted.id}`);
  assert.deepEqual(detail.body.ways[0].also_found_by, [{ handle: 'cy', name: 'Cy' }]);
  assert.equal((await t.call('POST', `/signs/${posted.id}/solve`, { body: { text: '7 = 7' } })).res.status, 401);
  assert.equal((await solve('7 + 7 = 14', 'cy')).res.status, 400, 'checked as a way is');
  assert.equal((await solve('19 − 12 = 7', 'cy')).body.result, 'new_way');
});

test('who also found a way leaves out a player you blocked', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const [first] = await t.store.listWays(posted.id);
  await t.call('POST', `/signs/${posted.id}/solve`, { as: 'cy', body: { text: first.text } });
  await t.call('POST', '/players/cy/block', { as: 'ben' });
  const seen = await t.call('GET', `/signs/${posted.id}`, { as: 'ben' });
  assert.deepEqual(seen.body.ways[0].also_found_by, []);
  const all = await t.call('GET', `/signs/${posted.id}`);
  assert.equal(all.body.ways[0].also_found_by.length, 1);
});

test('the same way as one by a player you blocked: found too, and the answer names no one', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  await t.call('POST', `/signs/${posted.id}/solve`, { as: 'cy', body: { text: '7 + 12 = 19' } });
  await t.call('POST', '/players/cy/block', { as: 'ben' });
  const solved = await t.call('POST', `/signs/${posted.id}/solve`, { as: 'ben', body: { text: '7 + 12 = 19' } });
  assert.equal(solved.body.result, 'also_found');
  assert.equal(solved.body.way.by, null);
  assert.doesNotMatch(JSON.stringify(solved.body), /"cy"/);
  assert.deepEqual([solved.body.first_way, solved.body.way_count], [null, 0]);
});

test('the same way solved twice at once: one way, and the other found it too', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  const solve = (text: string, as: string) => t.call('POST', `/signs/${posted.id}/solve`, { as, body: { text } });
  const both = await Promise.all([solve('7 + 12 = 19', 'ben'), solve('7 + 12 = 19', 'cy')]);
  assert.deepEqual(both.map((a) => a.body.result).sort(), ['also_found', 'new_way']);
  assert.equal((await t.store.listWays(posted.id)).length, 1);
  assert.equal((await t.store.listCoFinds(posted.id)).length, 1);
});

test('deleting an account takes its co-finds, and the co-finds on its ways', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  const solve = (text: string, as: string) => t.call('POST', `/signs/${posted.id}/solve`, { as, body: { text } });
  await solve('7 + 12 = 19', 'ben');
  await solve('7 + 12 = 19', 'cy');
  await solve('19 − 12 = 7', 'cy');
  await solve('19 − 12 = 7', 'ben');
  assert.equal((await t.store.listCoFinds(posted.id)).length, 2);
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  // Cy's credit on Ben's way went, and Ben's on Cy's way went with it.
  assert.deepEqual(await t.store.listCoFinds(posted.id), []);
  assert.deepEqual(
    (await t.store.listWays(posted.id)).map((w) => w.text),
    ['7 + 12 = 19']
  );
});

test('a co-find made on a way while its author is deleted is refused, not left behind', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  await t.call('POST', `/signs/${posted.id}/solve`, { as: 'cy', body: { text: '19 − 12 = 7' } });
  const [cysWay] = await t.store.listWays(posted.id);
  // Ben solves Cy's way just as the deletion reads the sign's co-finds.
  const read = t.store.listCoFinds.bind(t.store);
  let raced: string | undefined;
  t.store.listCoFinds = async (signId: string) => {
    raced ??= await t.store.addCoFind(
      { signId, wayId: cysWay.id, playerId: ben.id, createdAt: new Date().toISOString(), via: 'app' },
      cysWay
    );
    return read(signId);
  };
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  assert.equal(raced, 'gone', 'the way went first');
  assert.deepEqual(await read(posted.id), []);
});

test('a solve that lands while its solver is deleted credits nobody', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: '7 + 12 = 19' });
  const [way] = await t.store.listWays(posted.id);
  // Cy's solve was checked before the deletion and writes its co-find just after the sign's sweep.
  const remove = t.store.deletePlayer.bind(t.store);
  let raced: string | undefined;
  t.store.deletePlayer = async (id: string) => {
    raced = await t.store.addCoFind(
      { signId: posted.id, wayId: way.id, playerId: cy.id, createdAt: new Date().toISOString(), via: 'quiz' },
      way
    );
    await remove(id);
  };
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  assert.equal(raced, 'added', 'the player was still there');
  assert.deepEqual(await t.store.listCoFinds(posted.id), [], 'the sweep after the player went took it');
  const late = await t.store.addCoFind(
    { signId: posted.id, wayId: way.id, playerId: cy.id, createdAt: new Date().toISOString(), via: 'quiz' },
    way
  );
  assert.equal(late, 'gone', 'nothing credits a deleted player');
});

test('the same way sent twice at once is added once, and every new way counts', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  const add = (text: string, as: string) => t.call('POST', `/signs/${posted.id}/ways`, { as, body: { text } });
  const same = await Promise.all([add('7 + 12 = 19', 'ben'), add('7+12=19', 'cy')]);
  assert.deepEqual(same.map((a) => a.res.status).sort(), [201, 409]);
  const turned = await Promise.all([add('12 − 19 = −7', 'ben'), add('−7 = 12 − 19', 'cy')]);
  assert.deepEqual(turned.map((a) => a.res.status).sort(), [201, 409], 'the same way in another order');
  await Promise.all([add('19 − 12 = 7', 'ben'), add('19 − 7 = 12', 'cy')]);
  const sign = (await t.store.getSign(posted.id))!;
  assert.equal(sign.wayCount, 4);
  assert.equal((await t.store.listWays(posted.id)).length, 4);
  assert.ok(sign.firstWay);
});

test('ways sent one after another keep their order, even within a second', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  const texts = ['19 − 12 = 7', '19 − 7 = 12', '7 + 12 = 19', '7 − 19 = −12'];
  for (const text of texts) {
    assert.equal((await t.call('POST', `/signs/${posted.id}/ways`, { as: 'ben', body: { text } })).res.status, 201);
  }
  const detail = await t.call('GET', `/signs/${posted.id}`);
  assert.deepEqual(
    detail.body.ways.map((w: Json) => w.text),
    texts
  );
  assert.equal(detail.body.first_way.text, texts[0]);
  assert.equal((await t.call('GET', '/signs')).body.signs[0].first_way.text, texts[0]);
});

test('an unsolved sign gets its first way from whoever solves it', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined });
  assert.equal(posted.way_count, 0);
  const added = await t.call('POST', `/signs/${posted.id}/ways`, { as: 'ben', body: { text: '12 + 7 = 19' } });
  assert.deepEqual(added.body.first_way, { text: '12 + 7 = 19', tex: '12 + 7 = 19', value: '19' });
  assert.equal((await t.call('GET', '/signs')).body.signs[0].way_count, 1);
});

test('only its poster can delete a sign, and its photos go with it', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  assert.equal((await t.call('DELETE', `/signs/${posted.id}`, { as: 'ben' })).res.status, 404);
  assert.equal((await t.call('DELETE', `/signs/${posted.id}`, { as: 'ada' })).res.status, 204);
  assert.equal(await t.store.getSign(posted.id), undefined);
  assert.equal(await t.photos.get(posted.photos[0].id, 'large', 'shown'), undefined);
  assert.equal((await t.post()).body.slug, 'exit-7', 'the slug is free again');
});

test('a sign whose photo can’t be removed stays, to be deleted again', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const remove = t.photos.remove.bind(t.photos);
  t.photos.remove = async () => {
    throw new Error('the bucket is down');
  };
  assert.equal((await t.call('DELETE', `/signs/${posted.id}`, { as: 'ada' })).res.status, 500);
  assert.ok(await t.store.getSign(posted.id));
  t.photos.remove = remove;
  assert.equal((await t.call('DELETE', `/signs/${posted.id}`, { as: 'ada' })).res.status, 204);
  assert.equal(await t.photos.get(posted.photos[0].id, 'large', 'shown'), undefined);
});

test('a report the moderator agrees with hides the sign from everyone but its poster', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  assert.equal(
    (await t.call('POST', `/signs/${posted.id}/report`, { as: 'ada', body: { reason: 'x' } })).res.status,
    400
  );

  t.moderator.report = { verdict: 'hide', reason: 'It is an advertisement.' };
  const report = await t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'Spam' } });
  assert.equal(report.res.status, 200);
  assert.deepEqual(report.body, { outcome: 'hidden', note: 'It is an advertisement.' });
  assert.equal(t.moderator.reports[0].reason, 'Spam');
  assert.equal(t.moderator.reports[0].post.photos.length, 1, 'the moderator sees the posted photo');

  assert.equal((await t.call('GET', '/signs')).body.signs.length, 0);
  assert.equal((await t.call('GET', `/signs/${posted.id}`, { as: 'ben' })).res.status, 404);
  const mine = await t.call('GET', `/signs/${posted.id}`, { as: 'ada' });
  assert.equal(mine.body.visibility, 'hidden');
  assert.equal(mine.body.moderation_note, 'It is an advertisement.');

  // Its photos leave the public folder with it.
  const id = posted.photos[0].id;
  assert.equal(await t.photos.get(id, 'large', 'shown'), undefined);
  assert.ok(await t.photos.get(id, 'large', 'held'));
  assert.equal(mine.body.photos[0].thumb_url, `https://example.test/api/v1/me/photos/${id}/thumb`);
  assert.equal((await t.call('GET', `/me/photos/${id}/large`, { as: 'ada' })).res.status, 200);
});

test('a report after a hide that failed partway sees every photo, and a kept one puts them back', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const id = posted.photos[0].id;
  // A hide that moved the photo, then failed (as a CloudFront invalidation can) before the sign changed.
  await t.photos.hide(id);
  t.moderator.report = { verdict: 'keep', reason: 'Fine.' };
  const sent = await t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'Spam' } });
  assert.equal(sent.body.outcome, 'kept');
  assert.equal(t.moderator.reports.at(-1)!.post.photos.length, 1);
  assert.ok(await t.photos.get(id, 'large', 'shown'));
  assert.equal(await t.photos.get(id, 'large', 'held'), undefined);
});

test('a kept report puts back a thumbnail a failed hide left in held/', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const id = posted.photos[0].id;
  // S3 moved the thumbnail and failed on the large photo, so the large one is still public.
  t.photos.files.set(`held/${id}/thumb`, t.photos.files.get(`p/${id}/thumb`)!);
  t.photos.files.delete(`p/${id}/thumb`);
  t.moderator.report = { verdict: 'keep', reason: 'Fine.' };
  const sent = await t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'Spam' } });
  assert.equal(sent.body.outcome, 'kept');
  assert.ok(await t.photos.get(id, 'thumb', 'shown'));
  assert.ok(await t.photos.get(id, 'large', 'shown'));
  assert.equal(await t.photos.get(id, 'thumb', 'held'), undefined);
});

test('two reports of one sign at once are looked at one after the other', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const send = (as: string) => t.call('POST', `/signs/${posted.id}/report`, { as, body: { reason: 'Spam' } });
  const both = await Promise.all([send('ben'), send('cy')]);
  assert.deepEqual(both.map((r) => r.res.status).sort(), [200, 409]);
  assert.equal(t.moderator.reports.length, 1);
  assert.equal((await send(both[0].res.status === 409 ? 'ben' : 'cy')).res.status, 200, 'the lease is given back');
});

test('one player’s two reports of a sign at once are looked at once', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const send = () => t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'Spam' } });
  await Promise.all([send(), send()]);
  assert.equal(t.moderator.reports.length, 1);
});

test('deleting an account credits the poster of a sign that named only them', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const cy = (await t.store.allPlayers()).find((p) => p.handle === 'cy')!;
  await t.store.updateSign(posted.id, { finders: [{ playerId: cy.id, name: cy.name, role: 'found' }] });
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  const sign = (await t.store.getSign(posted.id))!;
  assert.deepEqual(
    sign.finders.map((f) => f.playerId),
    [sign.postedBy]
  );
});

test('an account deletion a busy sign refuses leaves no trace of the ways it took', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const cy = (await t.store.allPlayers()).find((p) => p.handle === 'cy')!;
  assert.equal(
    (await t.call('POST', `/signs/${posted.id}/ways`, { as: 'cy', body: { text: '19 − 7 = 12' } })).res.status,
    201
  );
  const before = (await t.store.getSign(posted.id))!;
  await t.store.updateSign(posted.id, {
    finders: [...before.finders, { playerId: cy.id, name: cy.name, role: 'found' }]
  });
  const summary = async () => {
    const sign = (await t.store.getSign(posted.id))!;
    const ways = await t.store.listWays(posted.id);
    assert.equal(sign.wayCount, ways.length);
    assert.equal(sign.firstWay?.playerId, ways[0]?.playerId);
    assert.ok(!ways.some((w) => w.playerId === cy.id));
  };
  await t.store.lease(`finders:${posted.id}`, 'someone-else', 60);
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 409);
  await summary();
  // A try that stopped before the sign was brought up to date is made good by the next.
  await t.store.updateSign(posted.id, {
    wayCount: 9,
    firstWay: { text: '19 − 7 = 12', value: '12', playerId: cy.id }
  });
  await t.store.endLease(`finders:${posted.id}`, 'someone-else');
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  await summary();
  assert.ok(!(await t.store.getSign(posted.id))!.finders.some((f) => f.playerId === cy.id));
});

test('a kept report is answered once per player', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const send = () => t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'I don’t like it' } });
  const first = await send();
  assert.deepEqual(first.body, { outcome: 'kept', note: 'Nothing wrong with it.' });
  t.moderator.report = { verdict: 'hide', reason: 'changed its mind' };
  assert.deepEqual((await send()).body, first.body);
  assert.equal(t.moderator.reports.length, 1);
  assert.equal((await t.call('GET', '/signs')).body.signs.length, 1);
});

test('a moderator that can’t answer a report leaves the sign as it was', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  t.moderator.report = 'unavailable';
  const sent = await t.call('POST', `/signs/${posted.id}/report`, { as: 'ben', body: { reason: 'Spam' } });
  assert.equal(sent.res.status, 503);
  assert.equal(await t.store.getReport(posted.id, ben.id), undefined);
  assert.equal((await t.call('GET', '/signs')).body.signs.length, 1);
});

test('blocking a player hides their signs and ways from you alone', async () => {
  const t = await setup();
  const { body: bens } = await t.post({ title: 'Ben’s sign' }, 'ben');
  const { body: adas } = await t.post({ title: 'Ada’s sign' }, 'ada');
  await t.call('POST', `/signs/${adas.id}/ways`, { as: 'ben', body: { text: '19 − 7 = 12' } });

  assert.equal((await t.call('POST', '/players/ada/block', { as: 'ada' })).res.status, 400);
  assert.equal((await t.call('POST', '/players/nobody/block', { as: 'ada' })).res.status, 404);
  assert.equal((await t.call('POST', '/players/ben/block', { as: 'ada' })).res.status, 204);

  const feed = await t.call('GET', '/signs', { as: 'ada' });
  assert.deepEqual(
    feed.body.signs.map((s: Json) => s.id),
    [adas.id]
  );
  assert.equal((await t.call('GET', `/signs/${bens.id}`, { as: 'ada' })).res.status, 404);
  const detail = await t.call('GET', `/signs/${adas.id}`, { as: 'ada' });
  assert.deepEqual(
    detail.body.ways.map((w: Json) => w.by.handle),
    ['ada']
  );
  assert.equal((await t.call('GET', '/signs', { as: 'cy' })).body.signs.length, 2, 'others still see both');
  assert.deepEqual((await t.call('GET', '/me/blocks', { as: 'ada' })).body, {
    players: [{ handle: 'ben', name: 'Ben' }]
  });

  assert.equal((await t.call('DELETE', '/players/ben/block', { as: 'ada' })).res.status, 204);
  assert.equal((await t.call('GET', '/signs', { as: 'ada' })).body.signs.length, 2);
});

test('a blocked player’s first way is left out of the sign’s summary too', async () => {
  const t = await setup();
  const { body: posted } = await t.post({ way: undefined }, 'ada');
  await t.call('POST', `/signs/${posted.id}/ways`, { as: 'ben', body: { text: '19 − 7 = 12' } });
  await t.call('POST', `/signs/${posted.id}/ways`, { as: 'cy', body: { text: '7 + 12 = 19' } });
  await t.call('POST', '/players/ben/block', { as: 'ada' });

  const detail = await t.call('GET', `/signs/${posted.id}`, { as: 'ada' });
  assert.deepEqual(detail.body.first_way, { text: '7 + 12 = 19', tex: '7 + 12 = 19', value: '19' });
  assert.equal(detail.body.way_count, 1);
  const feed = await t.call('GET', '/signs', { as: 'ada' });
  assert.deepEqual(feed.body.signs[0].first_way, detail.body.first_way, 'the first way Ada can see');
  assert.equal(feed.body.signs[0].way_count, 1, 'and only the ways Ada can see');
  const player = await t.call('GET', '/players/ada', { as: 'ada' });
  for (const list of ['/signs/popular', '/signs/complex', '/signs/near?lat=44&lng=-93']) {
    for (const s of [...(await t.call('GET', list, { as: 'ada' })).body.signs, player.body.signs[0]]) {
      assert.deepEqual([s.first_way.text, s.way_count], ['7 + 12 = 19', 1], list);
    }
  }
  assert.equal((await t.call('GET', '/signs')).body.signs[0].way_count, 2, 'everyone else counts both');
  const others = await t.call('GET', '/signs', { as: 'cy' });
  assert.deepEqual(others.body.signs[0].first_way, { text: '19 − 7 = 12', tex: '19 - 7 = 12', value: '12' });
  assert.equal('player_id' in others.body.signs[0].first_way, false, 'who found it stays out');
});

test('a replayed post leaves out the ways of players its poster blocked since', async () => {
  const t = await setup();
  const headers = { 'idempotency-key': 'post-key-0004' };
  const { body: posted } = await t.post({}, 'ada', headers);
  await t.call('POST', `/signs/${posted.id}/ways`, { as: 'ben', body: { text: '19 − 12 = 7' } });
  assert.equal((await t.call('POST', '/players/ben/block', { as: 'ada' })).res.status < 300, true);
  const replay = await t.call('POST', '/signs', {
    as: 'ada',
    headers,
    body: {
      photo_ids: posted.photos.map((p: Json) => p.id),
      title: 'Exit 7',
      numbers: [{ value: '7' }],
      place: { label: 'Testville' },
      found_on: '2026-06-01'
    }
  });
  assert.equal(replay.res.status, 201);
  assert.equal(replay.body.id, posted.id);
  assert.deepEqual(
    replay.body.ways.map((w: Json) => w.by.handle),
    ['ada']
  );
});

test('a new way doesn’t bring back a sign a report hid', async () => {
  const t = await setup();
  await t.store.putSign(sign({ id: '01JS0000000000000000000009', title: 'Hidden', postedBy: ben.id }));
  const before = (await t.store.getSign('01JS0000000000000000000009'))!;
  await t.store.updateSign(before.id, { visibility: 'hidden', moderation: { note: 'No.', at: before.postedAt } });
  // A way added from a copy read before the hide only changes the way fields.
  await t.store.updateSign(before.id, { wayCount: 2, firstWay: before.firstWay });
  const after = (await t.store.getSign(before.id))!;
  assert.equal(after.visibility, 'hidden');
  assert.equal(after.wayCount, 2);
});

test('deleting an account takes its posted photos and its reports with it', async () => {
  const t = await setup();
  const { body: adas } = await t.post({ title: 'Ada’s sign' }, 'ada');
  const { body: bens } = await t.post({ title: 'Ben’s sign' }, 'ben');
  await t.call('POST', `/signs/${bens.id}/report`, { as: 'ada', body: { reason: 'Spam' } });
  assert.ok(await t.store.getReport(bens.id, ada.id));
  assert.equal((await t.call('DELETE', '/me', { as: 'ada' })).res.status, 204);
  assert.equal(await t.photos.get(adas.photos[0].id, 'large', 'shown'), undefined);
  assert.equal(await t.store.getReport(bens.id, ada.id), undefined);
  assert.ok(await t.photos.get(bens.photos[0].id, 'large', 'shown'));
});

test('each kind of post has a daily limit', async () => {
  const t = await setup();
  const now = nowSeconds();
  for (let i = 0; i < LIMITS.uploadsADay; i++) await t.store.bump(`uploads:${ada.id}`, 86400, now);
  const upload = await t.call('POST', '/photos', { as: 'ada', raw: await photo() });
  assert.equal(upload.res.status, 429);
  for (let i = 0; i < LIMITS.postsADay; i++) await t.store.bump(`posts:${ben.id}`, 86400, now);
  const posted = await t.post({}, 'ben');
  assert.equal(posted.res.status, 429);
  assert.equal(t.moderator.posts.length, 0, 'the moderator isn’t asked once the limit is reached');
});

test('a post and a way answer with the badges they unlocked, and /me has them all', async () => {
  const t = await setup();
  const first = await t.post();
  assert.deepEqual(
    first.body.unlocked.map((b: Json) => b.id),
    ['first-sign', 'year-2026']
  );
  assert.equal(first.body.unlocked[0].sign.slug, 'exit-7');
  const second = await t.post({ title: 'Exit 8', found_on: '2026-06-03' });
  assert.deepEqual(
    second.body.unlocked.map((b: Json) => b.id),
    ['road-trip'],
    'nothing already earned'
  );
  const way = await t.call('POST', `/signs/${first.body.id}/ways`, { as: 'ben', body: { text: '19 − 12 = 7' } });
  assert.equal(way.res.status, 201);
  assert.deepEqual(
    way.body.unlocked.map((b: Json) => b.id),
    // Ben's is the sign's second way, on Ada's sign: Cracked It.
    ['second-opinion', 'cracked-it']
  );
  const again = await t.call('POST', `/signs/${first.body.id}/ways`, { as: 'ben', body: { text: '19 − 7 = 12' } });
  assert.deepEqual(
    again.body.unlocked.map((b: Json) => b.id),
    ['another-way']
  );
  const me = await t.call('GET', '/me', { as: 'ada' });
  assert.deepEqual(
    me.body.badges.map((b: Json) => b.id),
    ['first-sign', 'company', 'road-trip', 'year-2026']
  );
});

test('a held post unlocks nothing until it is shown', async () => {
  const t = await setup();
  t.moderator.post = { verdict: 'hold', reason: 'Not now.', alt: [] };
  const { body } = await t.post();
  assert.deepEqual(body.unlocked, []);
  assert.deepEqual((await t.call('GET', '/me', { as: 'ada' })).body.badges, []);
});

test('badges leave out what a blocked player did, for the one who blocked them', async () => {
  const t = await setup();
  const { body: adas } = await t.post();
  await t.call('POST', `/signs/${adas.id}/ways`, { as: 'ben', body: { text: '19 − 12 = 7' } });
  const ids = async (as: string) =>
    (await t.call('GET', '/players/ada', { as })).body.badges.map((b: Json) => b.id) as string[];
  assert.ok((await ids('ada')).includes('company'));
  await t.call('POST', '/players/ben/block', { as: 'ada' });
  assert.ok(!(await ids('ada')).includes('company'));
  assert.ok((await ids('cy')).includes('company'), 'others still see it');
});

test('a post and a way unlock their badges even when a read straight after misses the write', async () => {
  const t = await setup();
  // A read that lags the write: it sees no signs at all, and no ways.
  t.store.allSigns = async () => [];
  t.store.listWays = async () => [];
  const posted = await t.post();
  assert.deepEqual(
    posted.body.unlocked.map((b: Json) => b.id),
    ['first-sign', 'year-2026']
  );
});

test('a profile photo is cropped square, stripped, moderated and shown in place of the letter', async () => {
  const t = await setup();
  await t.post();
  const wide = await sharp({ create: { width: 300, height: 120, channels: 3, background: '#004c80' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'a camera' } })
    .toBuffer();
  const { res, body } = await t.call('PUT', '/me/avatar', { as: 'ada', raw: wide });
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(t.moderator.avatars.length, 1);
  const id = (await t.store.getPlayer(ada.id))!.avatar!;
  assert.equal(body.avatar_url, `https://example.test/p/${id}/large.jpg`);
  assert.equal(body.avatar_thumb_url, `https://example.test/p/${id}/thumb.jpg`);
  const large = (await t.photos.get(id, 'large', 'shown'))!;
  const meta = await sharp(large).metadata();
  assert.deepEqual([meta.width, meta.height], [512, 512]);
  assert.equal(meta.exif, undefined);
  assert.deepEqual([(await sharp((await t.photos.get(id, 'thumb', 'shown'))!).metadata()).width], [160]);
  // Everyone sees it: the player list, the page and the finders' faces on the site.
  const players = await t.call('GET', '/players');
  assert.equal(players.body.players.find((p: Json) => p.handle === 'ada').avatar_url, body.avatar_url);
  assert.equal((await t.call('GET', '/players/ada')).body.avatar_thumb_url, body.avatar_thumb_url);
  assert.equal((await t.call('GET', '/players/ben')).body.avatar_url, null);

  // A new photo replaces the old one, whose files go.
  const again = await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo('#b01c33') });
  assert.equal(again.res.status, 200);
  assert.notEqual(again.body.avatar_url, body.avatar_url);
  assert.equal(await t.photos.get(id, 'large', 'shown'), undefined);

  // Removing it brings the letter back, and removing none is fine.
  const next = (await t.store.getPlayer(ada.id))!.avatar!;
  const removed = await t.call('DELETE', '/me/avatar', { as: 'ada' });
  assert.equal(removed.res.status, 200);
  assert.equal(removed.body.avatar_url, null);
  assert.equal(await t.photos.get(next, 'large', 'shown'), undefined);
  assert.equal((await t.call('DELETE', '/me/avatar', { as: 'ada' })).res.status, 200);
});

test('a profile photo the moderator wouldn’t show is refused and kept nowhere', async () => {
  const t = await setup();
  t.moderator.avatar = { verdict: 'hold', reason: 'That one can’t be your photo.' };
  const { res, body } = await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo() });
  assert.equal(res.status, 422);
  assert.equal(body.error.code, 'refused');
  assert.equal(body.error.message, 'That one can’t be your photo.');
  assert.equal((await t.store.getPlayer(ada.id))!.avatar, undefined);
  assert.equal(t.photos.files.size, 0);

  t.moderator.avatar = 'unavailable';
  assert.equal((await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo() })).res.status, 503);
  assert.equal(t.photos.files.size, 0);
});

test('a profile photo needs a sign-in, a photo, and stays under the limits', async () => {
  const t = await setup();
  assert.equal((await t.call('PUT', '/me/avatar', { raw: await photo() })).res.status, 401);
  assert.equal((await t.call('DELETE', '/me/avatar')).res.status, 401);
  const gif = await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo(), type: 'image/gif' });
  assert.equal(gif.res.status, 400);
  const junk = await t.call('PUT', '/me/avatar', { as: 'ada', raw: Buffer.from('not a photo') });
  assert.equal(junk.res.status, 400);
  const big = await t.call('PUT', '/me/avatar', { as: 'ada', raw: Buffer.alloc(LIMITS.photoBytes + 1) });
  assert.equal(big.res.status, 413);
  for (let i = 0; i < LIMITS.avatarsADay; i++) {
    assert.equal((await t.call('PUT', '/me/avatar', { as: 'ben', raw: await photo() })).res.status, 200);
  }
  const over = await t.call('PUT', '/me/avatar', { as: 'ben', raw: await photo() });
  assert.equal(over.res.status, 429);
});

test('deleting an account takes its profile photo with it', async () => {
  const t = await setup();
  await t.call('PUT', '/me/avatar', { as: 'cy', raw: await photo() });
  const id = (await t.store.getPlayer(cy.id))!.avatar!;
  assert.ok(await t.photos.get(id, 'large', 'shown'));
  assert.equal((await t.call('DELETE', '/me', { as: 'cy' })).res.status, 204);
  assert.equal(await t.photos.get(id, 'large', 'shown'), undefined);
});

/** The public (p/) and held keys: what a failed change must not leave behind. Uploads expire. */
const shown = (photos: MemoryPhotoStore) => [...photos.files.keys()].filter((k) => !k.startsWith('uploads/'));

test('a profile photo that fails to save leaves no public files, and one saved before the error stays', async () => {
  const t = await setup();
  t.photos.publish = async () => {
    throw new Error('the bucket is down');
  };
  assert.equal((await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo() })).res.status, 500);
  t.photos.publish = MemoryPhotoStore.prototype.publish.bind(t.photos);
  assert.deepEqual(shown(t.photos), []);

  const setAvatar = t.store.setAvatar.bind(t.store);
  t.store.setAvatar = async () => {
    throw new Error('the table is down');
  };
  assert.equal((await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo() })).res.status, 500);
  assert.deepEqual(shown(t.photos), []);
  assert.equal((await t.store.getPlayer(ada.id))!.avatar, undefined);

  // The update landed and only its answer was lost: the photo is the player's, so it stays.
  t.store.setAvatar = async (id, avatar) => {
    await setAvatar(id, avatar);
    throw new Error('the answer was lost');
  };
  assert.equal((await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo() })).res.status, 500);
  const kept = (await t.store.getPlayer(ada.id))!.avatar!;
  assert.ok(await t.photos.get(kept, 'large', 'shown'));

  // And when the read that would tell is down too, the photo stays: the player may be showing it.
  const getPlayer = t.store.getPlayer.bind(t.store);
  t.store.getPlayer = (async (id: string, consistent?: boolean) => {
    if (consistent) throw new Error('the table is down');
    return getPlayer(id);
  }) as typeof t.store.getPlayer;
  assert.equal((await t.call('PUT', '/me/avatar', { as: 'ada', raw: await photo('#004c80') })).res.status, 500);
  t.store.getPlayer = getPlayer;
  const latest = (await t.store.getPlayer(ada.id))!.avatar!;
  assert.notEqual(latest, kept);
  assert.ok(await t.photos.get(latest, 'large', 'shown'));
});

test('a profile photo waits for an account delete that is under way', async () => {
  const t = await setup();
  assert.ok(await t.store.lease(`heart:${cy.id}`, 'a delete', 300));
  const set = await t.call('PUT', '/me/avatar', { as: 'cy', raw: await photo() });
  assert.equal(set.res.status, 409);
  assert.equal((await t.call('DELETE', '/me/avatar', { as: 'cy' })).res.status, 409);
  assert.equal(t.photos.files.size, 0);
});

test('a duplicate report is kept for later and changes nothing', async () => {
  const t = await setup();
  const { body: first } = await t.post();
  const { body: second } = await t.post();
  const send = (body: Record<string, unknown>, as = 'ben') =>
    t.call('POST', `/signs/${second.id}/duplicate`, { as, body });
  const sent = await send({ same_as: first.slug, note: 'Same exit, a year later' });
  assert.equal(sent.res.status, 200);
  assert.deepEqual(sent.body, { same_as: first.slug, note: 'Same exit, a year later' });
  const kept = await t.store.getDuplicate(second.id, ben.id);
  assert.equal(kept?.sameAs, first.id);
  assert.equal(kept?.note, 'Same exit, a year later');
  assert.equal(t.moderator.reports.length, 0, 'the moderator never sees it');
  assert.equal((await t.call('GET', '/signs')).body.signs.length, 2, 'both signs stay shown');

  // Another replaces it, and a note is optional; the poster can report their own sign.
  assert.deepEqual((await send({ same_as: first.id })).body, { same_as: first.slug, note: null });
  assert.equal((await t.store.getDuplicate(second.id, ben.id))?.note, undefined);
  assert.equal((await send({ same_as: first.slug }, 'ada')).res.status, 200);
});

test('a duplicate report needs another sign this player can see', async () => {
  const t = await setup();
  const { body: posted } = await t.post();
  const send = (body: Record<string, unknown>) => t.call('POST', `/signs/${posted.id}/duplicate`, { as: 'ben', body });
  assert.equal((await send({ same_as: posted.slug })).res.status, 400, 'not itself');
  assert.equal((await send({ same_as: 'no-such-sign' })).res.status, 404);
  assert.equal((await send({})).res.status, 400);
  assert.equal((await send({ same_as: posted.slug, extra: 1 })).res.status, 400);
  assert.equal(
    (await t.call('POST', `/signs/${posted.id}/duplicate`, { body: { same_as: posted.slug } })).res.status,
    401,
    'signed in only'
  );
});

test('a duplicate report goes with its sign', async () => {
  const t = await setup();
  const { body: first } = await t.post();
  const { body: second } = await t.post();
  await t.call('POST', `/signs/${second.id}/duplicate`, { as: 'ben', body: { same_as: first.slug } });
  assert.equal((await t.call('DELETE', `/signs/${second.id}`, { as: 'ada' })).res.status, 204);
  assert.equal(await t.store.getDuplicate(second.id, ben.id), undefined);
});

test('a way that only adds a do-nothing identity is the same way: no new way and no found too', async () => {
  const t = await setup();
  const numbers = ['7', '12', '19', '1'].map((value) => ({ value }));
  const { body: posted } = await t.post({ numbers, way: '(7 + 12) × 1 = 19' });
  const add = (text: string, as = 'ben') => t.call('POST', `/signs/${posted.id}/ways`, { as, body: { text } });
  const solve = (text: string, as = 'cy') => t.call('POST', `/signs/${posted.id}/solve`, { as, body: { text } });

  // Jamie, 2026-11-12: "agree these should not be considered new."
  for (const text of [
    '(7 + 12) × 1! = 19',
    '(12 + 7) × √1 = 19',
    '(−(−7) + 12) × 1 = 19',
    '19 = (12 + −(−7)) × 1',
    '1!! × (7 + 12) = 19'
  ]) {
    const twin = await add(text);
    assert.equal(twin.res.status, 409, text);
    assert.equal(twin.body.error.code, 'conflict');
    assert.equal(twin.body.error.message, REORDERED);
    const solved = await solve(text);
    assert.equal(solved.res.status, 409, text);
    assert.equal(solved.body.error.message, REORDERED, 'a twin is never a found too');
  }
  // x^1 is the identity; x × 1 isn't, so these two are different ways.
  const power = await add('(7 + 12)^1 = 19');
  assert.equal(power.res.status, 201);
  const twinOfPower = await solve('7 + 12 = 19^1');
  assert.equal(twinOfPower.res.status, 409);
  assert.equal(twinOfPower.body.error.message, REORDERED);
  // The exact math again is still a found too.
  const too = await solve('(7 + 12) × 1 = 19');
  assert.equal(too.res.status, 200);
  assert.equal(too.body.result, 'also_found');
  assert.equal((await t.store.listWays(posted.id)).length, 2);
});

test('a way posted before the identities joined the rule keeps its place, and its twin is refused', async () => {
  const t = await setup();
  const numbers = ['7', '12', '19', '1'].map((value) => ({ value }));
  const { body: posted } = await t.post({ numbers, way: '(7 + 12) × 1 = 19' });
  // Posting compares a new way with the ways on the sign as it reads them, so where a way's
  // SAME row came from doesn't matter here (test/store.test.ts has the old rows).
  await t.store.addWay({
    id: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
    signId: posted.id,
    playerId: ben.id,
    text: '(7 + 12)^1! = 19',
    value: '19',
    numbers: ['7', '12', '1', '19'],
    createdAt: '2026-11-01T00:00:00.000Z'
  });
  const twin = await t.call('POST', `/signs/${posted.id}/solve`, { as: 'cy', body: { text: '19 = 12 + 7^1' } });
  assert.equal(twin.res.status, 409);
  assert.equal(twin.body.error.message, REORDERED);
  const ways = await t.store.listWays(posted.id);
  assert.ok(
    ways.some((w) => w.text === '(7 + 12)^1! = 19'),
    'the old way stays as it was written'
  );
});
