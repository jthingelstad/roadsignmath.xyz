// A player's current name on every sign they posted or found (Jamie, 2026-12-24): a sign keeps its
// finders' names as they were when it was posted, and every page, file and answer draws the name
// the player has now. A name typed for someone who doesn't play stays as typed. Fictional players
// and signs on the memory store.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../src/api/app.ts';
import { finderName } from '../src/api/views.ts';
import { MemoryMailer } from '../src/mail/mailer.ts';
import { MemoryPhotoStore } from '../src/photos.ts';
import { MemoryStore } from '../src/store/memory.ts';
import { addPlayer, addSign, nowSeconds } from '../src/store/store.ts';
import { ada, ben, sign, way } from './support/fixtures.ts';
import { ScriptedModerator } from './support/moderator.ts';

const S1 = '01JS0000000000000000000001';
const S2 = '01JS0000000000000000000002';

async function setup() {
  const store = new MemoryStore();
  const moderator = new ScriptedModerator();
  const app = createApp({
    store,
    urls: { site: 'https://example.test', quiz: 'https://quiz.example.test' },
    mailer: new MemoryMailer(),
    photos: new MemoryPhotoStore(),
    moderator,
    clientIp: () => '192.0.2.1',
    quizOpen: true,
    siteSignInOpen: true
  });
  const tokens: Record<string, string> = {};
  for (const player of [ada, ben]) {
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
  // Ada posted this one, with a passenger who doesn't play, typed in by name.
  await addSign(
    store,
    sign({
      id: S1,
      title: 'Seven Twelve',
      finders: [
        { playerId: ada.id, name: 'Ada', role: 'took_photo' },
        { name: 'Aunt Ada', role: 'spotted' }
      ]
    })
  );
  await store.putWay(way(S1));
  // Ben posted this one and named Ada a finder.
  await addSign(
    store,
    sign({
      id: S2,
      title: 'Twelve Seven',
      place: { label: 'Testville, Minnesota', state: 'MN', lat: 44.981, lng: -93.271, approximate: true },
      postedBy: ben.id,
      finders: [
        { playerId: ben.id, name: 'Ben', role: 'found' },
        { playerId: ada.id, name: 'Ada', role: 'spotted' }
      ],
      firstWay: { text: '12 + 7 = 19', value: '19', playerId: ben.id }
    })
  );
  const get = async (path: string, as?: { handle: string; front?: 'quiz' }) => {
    const headers: Record<string, string> = {};
    if (as) headers.cookie = `${as.front ? 'rsm_quiz' : 'rsm_session'}=${tokens[as.handle]}`;
    if (as?.front) headers['X-RSM-Front'] = as.front;
    const res = await app.request(path, { headers });
    assert.equal(res.status, 200, path);
    return await res.text();
  };
  const api = (method: string, path: string, handle: string, body: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${tokens[handle]}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  return { store, moderator, get, api };
}

/** Where a finder's name is drawn: the API, the pages, the open files, the feeds, Quiz. */
const PLACES: [string, { handle: string; front?: 'quiz' }?][] = [
  ['/api/v1/signs'],
  [`/api/v1/signs/${S1}`],
  [`/api/v1/signs/${S2}`],
  ['/api/v1/map'],
  ['/api/v1/players/ada'],
  ['/'],
  ['/signs'],
  ['/signs/seven-twelve'],
  ['/signs/twelve-seven'],
  ['/players/ada'],
  ['/signs.json'],
  ['/signs.geojson'],
  ['/feed.xml'],
  ['/feed.json'],
  ['/players/ada/feed.xml'],
  ['/llms-full.txt'],
  ['/signs/seven-twelve/ways', { handle: 'ben', front: 'quiz' }],
  ['/you/report/duplicate/twelve-seven', { handle: 'ada' }]
];

test('a new name shows on every sign the player posted or found; a typed name stays as typed', async () => {
  const t = await setup();
  for (const [path, as] of PLACES) assert.match(await t.get(path, as), /\bAda\b/, `${path} names Ada`);

  const renamed = await t.api('PATCH', '/me', 'ada', { name: 'Countess' });
  assert.equal(renamed.status, 200);

  for (const [path, as] of PLACES) {
    const body = await t.get(path, as);
    assert.match(body, /\bCountess\b/, `${path} has the new name`);
    assert.doesNotMatch(body.replaceAll('Aunt Ada', ''), /\bAda\b/, `${path} has the old one nowhere`);
  }
  assert.match(await t.get('/signs/seven-twelve'), /Aunt Ada/, 'who was typed in is as typed');

  // Nothing on the stored signs changed.
  const kept = await t.store.getSign(S1);
  assert.deepEqual(
    kept!.finders.map((f) => f.name),
    ['Ada', 'Aunt Ada']
  );
});

test('the moderator looks at a reported sign under the names it shows', async () => {
  const t = await setup();
  await t.api('PATCH', '/me', 'ada', { name: 'Countess' });
  assert.equal((await t.api('POST', `/signs/${S1}/report`, 'ben', { reason: 'Not a sign.' })).status, 200);
  assert.deepEqual(t.moderator.reports.at(-1)!.post.finders, ['Countess', 'Aunt Ada']);
});

test('the name kept on the sign stands in for a player with none to read', () => {
  const people = new Map([[ada.id, { ...ada, name: '' }]]);
  assert.equal(finderName(people, { playerId: ada.id, name: 'Ada', role: 'found' }), 'Ada');
  assert.equal(finderName(people, { playerId: 'gone', name: 'Gone', role: 'found' }), 'Gone');
  assert.equal(finderName(people, { name: 'Aunt Ada', role: 'spotted' }), 'Aunt Ada');
});
