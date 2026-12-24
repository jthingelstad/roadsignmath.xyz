// Quiz open (`quizOpen`), through its front: signing in by code and by link, a name, and solving
// signs the ways the boards draw them. Fictional players and signs on the memory store.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import sharp from 'sharp';
import { createApp } from '../src/api/app.ts';
import { check, numbersLeftOut, numbersNotOnSign } from '../src/domain/equation.ts';
import type { Player } from '../src/domain/types.ts';
import { MemoryMailer } from '../src/mail/mailer.ts';
import { MemoryNewsletter } from '../src/newsletter.ts';
import { MemoryPhotoStore } from '../src/photos.ts';
import { CHECKER_JS, CHECKER_SOURCE_SHA } from '../src/quiz/checker.ts';
import { KEYPAD_JS } from '../src/quiz/keypad.ts';
import { FIRST_SIGNS, draw, smallFirst } from '../src/quiz/data.ts';
import { PHOTOS_JS } from '../src/quiz/photos.ts';
import { whatSwapped } from '../src/quiz/swapped.ts';
import { SESSION_IDLE } from '../src/auth/auth.ts';
import { quizOrigin } from '../src/quiz/quiz.tsx';
import { MemoryStore } from '../src/store/memory.ts';
import { LIMITS } from '../src/api/contract.ts';
import { MODERATOR_CALLS } from '../src/posting/posting.ts';
import { addPlayer, nowSeconds } from '../src/store/store.ts';
import { ada, ben, sign, way } from './support/fixtures.ts';
import { ScriptedModerator } from './support/moderator.ts';
import { browserMark } from './support/browser.ts';

const SITE = 'https://example.test';
const S1 = '01JS0000000000000000000001';
const S2 = '01JS0000000000000000000002';
const QUIZ = 'https://quiz.example.test';

const nameless: Player = {
  id: '01JNNNNNNNNNNNNNNNNNNNNNNN',
  handle: 'pnameless00',
  name: '',
  avatarColor: '#B01C33',
  createdAt: '2026-01-03T00:00:00.000Z'
};

async function setup() {
  const store = new MemoryStore();
  const mailer = new MemoryMailer();
  const photos = new MemoryPhotoStore();
  const moderator = new ScriptedModerator();
  const newsletter = new MemoryNewsletter();
  const app = createApp({
    store,
    urls: { site: SITE },
    mailer,
    photos,
    moderator,
    newsletter,
    clientIp: () => '192.0.2.1',
    quizOpen: true
  });
  const tokens: Record<string, string> = {};
  for (const player of [ada, ben, nameless]) {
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
  // A sign Ada solved, and one she posted without the math.
  await store.putSign(sign({ id: S1, title: 'Seven Twelve' }));
  await store.putWay(way(S1));
  await store.putSign(
    sign({
      id: S2,
      title: 'Unsolved Junction',
      firstWay: undefined,
      wayCount: 0,
      postedAt: '2026-01-11T12:00:00.000Z'
    })
  );
  const browser = browserMark();
  const quiz = async (
    path: string,
    init: {
      method?: string;
      form?: Record<string, string>;
      /** A multipart form, as a file input sends it. */
      upload?: FormData;
      as?: string;
      cookie?: string;
      origin?: string | null;
      /** Sent from another browser than the one the helper has been: without its sign-in mark. */
      elsewhere?: boolean;
    } = {}
  ) => {
    const headers: Record<string, string> = { 'X-RSM-Front': 'quiz' };
    const cookie = init.cookie ?? (init.as ? `rsm_quiz=${tokens[init.as]}` : undefined);
    if (cookie) headers.cookie = cookie;
    if (!init.elsewhere) browser.send(headers);
    let body: string | FormData | undefined;
    if (init.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(init.form).toString();
    } else if (init.upload) body = init.upload;
    if (body !== undefined && init.origin !== null) headers.origin = init.origin ?? QUIZ;
    const res = await app.request(path, {
      method: init.method ?? (body !== undefined ? 'POST' : 'GET'),
      headers,
      body
    });
    if (!init.elsewhere) browser.keep(res);
    return { res, html: await res.text(), location: res.headers.get('location') };
  };
  return { app, store, mailer, photos, moderator, newsletter, quiz, tokens };
}

const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const decoded = (html: string) =>
  html
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"');

test('Quiz’s origin is the site’s with quiz. in front, and localhost stays itself', () => {
  assert.equal(quizOrigin('https://roadsignmath.xyz'), 'https://quiz.roadsignmath.xyz');
  assert.equal(quizOrigin('http://localhost:8788'), 'http://localhost:8788');
});

test('signed out, home says how it works; every answer is private and uncached', async () => {
  const t = await setup();
  const { res, html } = await t.quiz('/');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(html.includes('Find the math in a road sign.'));
  assert.ok(html.includes('href="/next"'), 'the main action deals a sign, signed out too');
  assert.ok(html.includes('Play a sign'));
  assert.match(html, /<a class="plate try" href="\/signs\/[a-z-]+"/, 'the sample plate is a link to its sign');
  assert.ok(html.includes(`${SITE}/p/ph-${S1}/large.jpg`), 'photos come from the site');
  assert.ok(!html.includes('Coming soon'));
  const next = await t.quiz('/next');
  assert.equal(next.res.status, 303);
  assert.ok(['/signs/seven-twelve', '/signs/unsolved-junction'].includes(next.location!), next.location ?? '');
  assert.equal(next.res.headers.get('set-cookie'), null, 'no cookie before sign-in');
});

test('sign in by code: the Quiz email, a cookie only Quiz’s pages send, then a name', async () => {
  const t = await setup();
  const refused = await t.quiz('/signin', { form: { email: 'pat@example.com' }, origin: 'https://evil.example' });
  assert.equal(refused.res.status, 400);
  assert.equal(t.mailer.sent.length, 0, 'another site’s form sends nothing');
  const bare = await t.quiz('/signin', { form: { email: 'pat@example.com' }, origin: null });
  assert.equal(bare.res.status, 400, 'nor a POST with no Origin');

  const sent = await t.quiz('/signin', { form: { email: 'pat@example.com' } });
  assert.equal(sent.res.status, 303, 'the code page is its own address, so a refresh sends nothing');
  assert.match(sent.location!, /^\/signin\/code\?l=[0-9A-Z]{26}$/);
  assert.ok(!sent.location!.includes('example.com'), 'the address never goes in a URL');
  const started = await t.quiz(sent.location!);
  assert.equal(started.res.status, 200);
  assert.ok(decoded(started.html).includes('Check your email'));
  assert.ok(started.html.includes('pat@example.com'), 'read from the sign-in’s row');
  await t.quiz(sent.location!);
  assert.equal(t.mailer.sent.length, 1, 'showing the code page again sends no email');
  const mail = t.mailer.sent[0];
  assert.equal(mail.to, 'pat@example.com');
  assert.match(mail.text, /Tap to sign in to Road Sign Math Quiz:\nhttps:\/\/quiz\.example\.test\/signin\?l=/);
  assert.match(mail.text, /Or type this code on the sign-in page: \d{6}/);
  assert.ok(mail.html!.includes('/email/signin-quiz'), 'its own pixel path');
  const code = /code is (\d{6})/.exec(mail.subject)![1];
  const loginId = /name="login" value="([^"]+)"/.exec(started.html)![1];

  const wrong = await t.quiz('/signin/code', {
    form: { login: loginId, code: code === '000000' ? '111111' : '000000' }
  });
  assert.equal(wrong.res.status, 303);
  assert.equal(wrong.location, `/signin/code?l=${loginId}&said=wrong`);
  assert.ok(decoded((await t.quiz(wrong.location!)).html).includes('That code didn’t work.'));

  const again = await t.quiz('/signin', { form: { login: loginId, again: '1' } });
  assert.equal(t.mailer.sent.length, 2, 'send again: to the address the sign-in holds');
  assert.equal(t.mailer.sent[1].to, 'pat@example.com');
  assert.match(again.location!, /&said=sent$/);
  assert.ok(decoded((await t.quiz(again.location!)).html).includes('We sent another one.'));
  const newCode = /code is (\d{6})/.exec(t.mailer.sent[1].subject)![1];
  const newLogin = /l=([0-9A-Z]{26})/.exec(again.location!)![1];

  const done = await t.quiz('/signin/code', { form: { login: newLogin, code: newCode } });
  assert.equal(done.res.status, 303);
  assert.equal(done.location, '/name');
  const ended = decoded((await t.quiz(`/signin/code?l=${newLogin}`)).html);
  assert.ok(ended.includes('That sign-in has ended.'), 'a used sign-in’s code page goes back to the email');
  const cookie = done.res.headers.get('set-cookie')!;
  assert.match(cookie, /^rsm_session=rsm_[0-9A-Z]{26}_[\w-]{43};/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=15552000/);
  const jar = cookie.split(';')[0];

  assert.equal((await t.quiz('/next', { cookie: jar })).location, '/name', 'a name comes first');
  const named = await t.quiz('/name', { cookie: jar, form: { name: 'Pat' } });
  assert.equal(named.location, '/next');
  const next = await t.quiz('/next', { cookie: jar });
  assert.equal(next.res.status, 303);
  assert.ok(
    [`/signs/seven-twelve`, `/signs/unsolved-junction`].includes(next.location!),
    next.location ?? 'no location'
  );
  const pat = await t.store.getPlayer(/rsm_([0-9A-Z]{26})_/.exec(jar)![1]);
  assert.equal(pat?.name, 'Pat');
});

test('“Try this one in Quiz”: signing in on the way there lands on that sign, carried by its slug', async () => {
  const t = await setup();
  const out = await t.quiz(`/signs/seven-twelve`);
  assert.equal(out.res.status, 200, 'signed out: the sign and the keypad');
  assert.ok(out.html.includes('href="/signin?to=seven-twelve"'), 'the header’s Sign in keeps the sign');
  for (const tail of ['/ways', `/found?way=way-${S1}`]) {
    assert.equal(
      (await t.quiz(`/signs/seven-twelve${tail}`)).location,
      `/signin?to=seven-twelve`,
      `${tail}: still signed in only; sign in first, keeping the sign`
    );
  }
  const page = await t.quiz(`/signin?to=seven-twelve`);
  assert.ok(page.html.includes(`<input type="hidden" name="to" value="seven-twelve"/>`));
  const sent = await t.quiz('/signin', { form: { email: 'pat@example.com', to: 'seven-twelve' } });
  assert.match(sent.location!, /&to=seven-twelve$/);
  const started = await t.quiz(sent.location!);
  assert.equal(started.html.split(`name="to" value="seven-twelve"`).length - 1, 2, 'the code and send-again forms');
  assert.ok(started.html.includes(`href="/signin?to=seven-twelve"`), 'a different email keeps it too');
  const code = /code is (\d{6})/.exec(t.mailer.sent[0].subject)![1];
  const loginId = /name="login" value="([^"]+)"/.exec(started.html)![1];
  const done = await t.quiz('/signin/code', { form: { login: loginId, code, to: 'seven-twelve' } });
  assert.equal(done.location, `/name?to=seven-twelve`, 'a new player gives a name first');
  const jar = done.res.headers.get('set-cookie')!.split(';')[0];
  const naming = await t.quiz(`/name?to=seven-twelve`, { cookie: jar });
  assert.ok(naming.html.includes(`name="to" value="seven-twelve"`));
  const named = await t.quiz('/name', { cookie: jar, form: { name: 'Pat', to: 'seven-twelve' } });
  assert.equal(named.location, `/signs/seven-twelve`);
  assert.equal((await t.quiz(`/signin?to=seven-twelve`, { cookie: jar })).location, `/signs/seven-twelve`);

  // By the email's link instead of the code: the link carries the sign too.
  const linked = await t.quiz('/signin', { form: { email: ada.email!, to: 'unsolved-junction' } });
  assert.equal(linked.res.status, 303);
  const link = /(https:\/\/quiz\.example\.test\/signin\?[^\s]+)/.exec(t.mailer.sent.at(-1)!.text)![1];
  assert.ok(link.endsWith(`&to=unsolved-junction`), link);
  const opened = await t.quiz(new URL(link).pathname + new URL(link).search);
  assert.ok(opened.html.includes(`name="to" value="unsolved-junction"`));
  const loginId2 = /name="login" value="([^"]+)"/.exec(opened.html)![1];
  const token = /name="token" value="([^"]+)"/.exec(opened.html)![1];
  const viaLink = await t.quiz('/signin/link', { form: { login: loginId2, token, to: 'unsolved-junction' } });
  assert.equal(viaLink.location, `/signs/unsolved-junction`, 'Ada has a name: straight to the sign');

  // An id, as the links of 12 November 2026 carried it, still lands on the sign, by way of the
  // id's address.
  assert.equal((await t.quiz(`/signin?to=${S1}`, { cookie: jar })).location, `/signs/${S1}`);
  assert.equal((await t.quiz(`/signs/${S1}`, { cookie: jar })).location, '/signs/seven-twelve');
  assert.ok((await t.quiz(`/signin?to=${S1}`)).html.includes(`name="to" value="${S1}"`));

  for (const to of ['//evil.example', 'https://evil.example', '../next', 'Seven', 'a b', '-x', 'x'.repeat(81)]) {
    assert.equal((await t.quiz(`/signin?to=${encodeURIComponent(to)}`, { cookie: jar })).location, '/next', to);
    const blank = await t.quiz(`/signin?to=${encodeURIComponent(to)}`);
    assert.ok(!blank.html.includes('name="to"'), to);
  }
});

test('signed out: build the math, Send asks for sign-in, and the math comes back after the code and a name', async () => {
  const t = await setup();
  const before = (await t.store.allPlayers()).length;
  const page = await t.quiz('/signs/unsolved-junction');
  assert.equal(page.res.status, 200);
  assert.equal(page.res.headers.get('set-cookie'), null, 'no cookie before sign-in');
  for (const id of ['id="solve"', 'id="pad"', 'id="send"', 'action="/signs/unsolved-junction/solve"']) {
    assert.ok(page.html.includes(id), id);
  }
  assert.ok(decoded(page.html).includes('You’ll sign in to send. Your math is kept.'));

  // Send, signed out: checked as any way is, then the sign-in page carrying the math. Nothing kept.
  const asked = await t.quiz('/signs/unsolved-junction/solve', { form: { text: '19 − 12 = 7' } });
  assert.equal(asked.res.status, 200);
  assert.equal(asked.res.headers.get('set-cookie'), null);
  assert.ok(decoded(asked.html).includes('Sign in to send it'));
  assert.ok(asked.html.includes('name="to" value="unsolved-junction"'));
  assert.ok(decoded(asked.html).includes('name="math" value="19 − 12 = 7"'));
  assert.equal((await t.store.listWays(S2)).length, 0, 'nothing sent');
  assert.equal((await t.store.allPlayers()).length, before, 'no player data written');

  const sent = await t.quiz('/signin', {
    form: { email: 'pat@example.com', to: 'unsolved-junction', math: '19 − 12 = 7' }
  });
  assert.equal(sent.res.status, 303);
  // The address holds only the login (a random id, which can itself hold "19") and the sign.
  const at = new URL(sent.location!, QUIZ);
  assert.deepEqual([...at.searchParams.keys()], ['l', 'to'], 'the math never goes in an address');
  assert.equal(at.searchParams.get('to'), 'unsolved-junction');
  assert.ok(!decodeURIComponent(at.href).includes('−') && !at.href.includes('math'));
  const mailText = t.mailer.sent[0].text + t.mailer.sent[0].subject;
  assert.ok(!mailText.includes('19 − 12'), 'nor in the email');
  const codePage = await t.quiz(sent.location!);
  assert.ok(decoded(codePage.html).includes('Your math is kept.'), 'the code page shows it is kept');
  const loginId = /name="login" value="([^"]+)"/.exec(codePage.html)![1];
  const code = /code is (\d{6})/.exec(t.mailer.sent[0].subject)![1];

  // A wrong code keeps the sign-in, and the math with it.
  const wrong = await t.quiz('/signin/code', {
    form: { login: loginId, code: code === '000000' ? '111111' : '000000', to: 'unsolved-junction' }
  });
  assert.equal(wrong.res.status, 303);
  assert.ok(decoded((await t.quiz(wrong.location!)).html).includes('Your math is kept.'));

  // The right code: a new player gives a name first, the math carried on in the form.
  const done = await t.quiz('/signin/code', { form: { login: loginId, code, to: 'unsolved-junction' } });
  assert.equal(done.res.status, 200, 'drawn in answer to the POST, so the math stays out of the address');
  assert.ok(decoded(done.html).includes('What should we call you?'));
  assert.ok(decoded(done.html).includes('name="math" value="19 − 12 = 7"'));
  const jar = done.res.headers.get('set-cookie')!.split(';')[0];

  // A name that won't do keeps the math too.
  const blank = await t.quiz('/name', {
    cookie: jar,
    form: { name: ' ', to: 'unsolved-junction', math: '19 − 12 = 7' }
  });
  assert.equal(blank.res.status, 400);
  assert.ok(decoded(blank.html).includes('name="math" value="19 − 12 = 7"'));

  const named = await t.quiz('/name', {
    cookie: jar,
    form: { name: 'Pat', to: 'unsolved-junction', math: '19 − 12 = 7' }
  });
  assert.equal(named.res.status, 200);
  const landed = decoded(named.html);
  assert.ok(landed.includes('Your math is back: tap Send'));
  assert.ok(landed.includes('value="19 − 12 = 7"'), 'in the field the keypad reads, and the no-script form');
  assert.ok(landed.includes(`history.replaceState(null, '', "/signs/unsolved-junction")`));
  assert.equal((await t.store.listWays(S2)).length, 0, 'still nothing sent for them');

  // One tap of Send, as a signed-in player.
  const solved = await t.quiz('/signs/unsolved-junction/solve', { cookie: jar, form: { text: '19 − 12 = 7' } });
  assert.equal(solved.res.status, 303);
  assert.match(solved.location!, /^\/signs\/unsolved-junction\/found\?way=/);
  assert.equal((await t.store.listWays(S2)).length, 1);
});

test('a player with a name signing in by the link lands on the sign with the math back', async () => {
  const t = await setup();
  await t.quiz('/signin', { form: { email: ada.email!, to: 'seven-twelve', math: '19 − 7 = 12' } });
  const link = /(https:\/\/quiz\.example\.test\/signin\?[^\s]+)/.exec(t.mailer.sent[0].text)![1];
  // The link holds the login, its random token (either can hold "19") and the sign, never the math.
  const params = new URL(link).searchParams;
  assert.deepEqual([...params.keys()], ['l', 't', 'to'], 'the link carries the sign, never the math');
  assert.equal(params.get('to'), 'seven-twelve');
  assert.ok(!link.includes('math') && !decodeURIComponent(link).includes('−'));
  const opened = await t.quiz(new URL(link).pathname + new URL(link).search);
  const loginId = /name="login" value="([^"]+)"/.exec(opened.html)![1];
  const token = /name="token" value="([^"]+)"/.exec(opened.html)![1];
  const done = await t.quiz('/signin/link', { form: { login: loginId, token, to: 'seven-twelve' } });
  assert.equal(done.res.status, 200);
  assert.ok(decoded(done.html).includes('value="19 − 7 = 12"'));

  // Send the email again keeps it; a sign-in for another sign leaves it behind.
  const first = await t.quiz('/signin', {
    form: { email: 'sam@example.com', to: 'seven-twelve', math: '19 − 7 = 12' }
  });
  const samLogin = /l=([0-9A-Z]{26})/.exec(first.location!)![1];
  const resent = await t.quiz('/signin', { form: { login: samLogin, again: '1', to: 'seven-twelve' } });
  assert.match(resent.location!, /&said=sent$/);
  const newLogin = /l=([0-9A-Z]{26})/.exec(resent.location!)![1];
  assert.ok(decoded((await t.quiz(resent.location!)).html).includes('Your math is kept.'), 'send again keeps it');
  const code = /code is (\d{6})/.exec(t.mailer.sent.at(-1)!.subject)![1];
  const elsewhere = await t.quiz('/signin/code', { form: { login: newLogin, code, to: 'unsolved-junction' } });
  assert.equal(elsewhere.res.status, 303, 'not the sign the math was for: the usual way on');
  assert.equal(elsewhere.location, '/name?to=unsolved-junction');
});

test('a resend that hits a limit keeps the math for the next try', async () => {
  const t = await setup();
  const first = await t.quiz('/signin', {
    form: { email: 'lee@example.com', to: 'seven-twelve', math: '19 − 7 = 12' }
  });
  let login = /l=([0-9A-Z]{26})/.exec(first.location!)![1];
  let last = first;
  for (let i = 0; i < 10 && last.res.status === 303; i++) {
    last = await t.quiz('/signin', { form: { login, again: '1', to: 'seven-twelve' } });
    if (last.res.status === 303) login = /l=([0-9A-Z]{26})/.exec(last.location!)![1];
  }
  assert.equal(last.res.status, 429, 'the address limit');
  assert.ok(decoded(last.html).includes('name="math" value="19 − 7 = 12"'), 'the math is still in the form');
  const other = await t.quiz('/signin', { form: { login, again: '1', to: 'unsolved-junction' } });
  assert.equal(other.res.status, 429);
  assert.ok(!other.html.includes('name="math"'), 'never carried to another sign');
});

test('carried math is checked: too long, untrue or tampered math is never carried', async () => {
  const t = await setup();
  const long = '1+'.repeat(LIMITS.wayMax) + '1 = 7';
  const tooLong = await t.quiz('/signs/seven-twelve/solve', { form: { text: long } });
  assert.equal(tooLong.res.status, 400);
  assert.ok(decoded(tooLong.html).includes('That math is too long to send.'));
  assert.ok(!tooLong.html.includes('name="math"'));
  const untrue = await t.quiz('/signs/seven-twelve/solve', { form: { text: '7 + 12 = 20' } });
  assert.equal(untrue.res.status, 400, 'the same check as any way, said on the sign');
  assert.ok(!untrue.html.includes('name="math"'));
  assert.ok(untrue.html.includes('value="7 + 12 = 20"'), 'kept on the sign to change');

  // Posted straight to /signin, math that doesn't fit the sign is dropped, and the sign-in goes on.
  for (const math of [long, '7 + 12 = 20', '1 + 1 = 2', '<script>x</script>']) {
    const before = t.mailer.sent.length;
    const sent = await t.quiz('/signin', { form: { email: 'pat@example.com', to: 'seven-twelve', math } });
    assert.equal(sent.res.status, 303, math);
    assert.equal(t.mailer.sent.length, before + 1);
    const codePage = await t.quiz(sent.location!);
    assert.ok(!decoded(codePage.html).includes('Your math is kept.'), math);
  }
  // The name page re-checks what comes back in its form.
  const sent = await t.quiz('/signin', { form: { email: 'sam@example.com', to: 'seven-twelve', math: '19 − 7 = 12' } });
  const loginId = /l=([0-9A-Z]{26})/.exec(sent.location!)![1];
  const code = /code is (\d{6})/.exec(t.mailer.sent.at(-1)!.subject)![1];
  const done = await t.quiz('/signin/code', { form: { login: loginId, code, to: 'seven-twelve' } });
  const jar = done.res.headers.get('set-cookie')!.split(';')[0];
  const tampered = await t.quiz('/name', { cookie: jar, form: { name: 'Sam', to: 'seven-twelve', math: '1 + 1 = 2' } });
  assert.equal(tampered.res.status, 303, 'math the sign doesn’t take is dropped');
  assert.equal(tampered.location, '/signs/seven-twelve');
});

test('every signed-out POST must come from Quiz’s own pages', async () => {
  const t = await setup();
  for (const origin of ['https://evil.example', null]) {
    const send = await t.quiz('/signs/seven-twelve/solve', { form: { text: '19 − 7 = 12' }, origin });
    assert.equal(send.res.status, 400, String(origin));
    assert.ok(!send.html.includes('name="math"'));
    const signin = await t.quiz('/signin', {
      form: { email: 'pat@example.com', to: 'seven-twelve', math: '19 − 7 = 12' },
      origin
    });
    assert.equal(signin.res.status, 400, String(origin));
  }
  assert.equal(t.mailer.sent.length, 0);
});

test('without scripts, a signed-out player sends the typed math the same way', async () => {
  const t = await setup();
  const page = await t.quiz('/signs/seven-twelve');
  assert.match(page.html, /<form id="solve"[^>]*method="post" action="\/signs\/seven-twelve\/solve"/);
  assert.match(page.html, /<input id="text" class="field" name="text"/);
  const asked = await t.quiz('/signs/seven-twelve/solve', { form: { text: ' 19 − 7 = 12 ' } });
  assert.equal(asked.res.status, 200);
  assert.ok(decoded(asked.html).includes('name="math" value="19 − 7 = 12"'), 'trimmed, as a way is');
  assert.ok(!asked.html.includes('<script>document'), 'the sign-in page needs no script');
});

test('signed out, Next deals any shown sign with numbers, and the end needs no account', async () => {
  const t = await setup();
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) seen.add((await t.quiz('/next')).location!);
  assert.deepEqual([...seen].sort(), ['/signs/seven-twelve', '/signs/unsolved-junction']);
  assert.equal((await t.quiz('/next', { as: 'pnameless00' })).location, '/name', 'a nameless player names first');
  assert.equal((await t.quiz('/signs/seven-twelve', { as: 'pnameless00' })).location, '/name?to=seven-twelve');
  for (const path of ['/solved', '/profile']) assert.equal((await t.quiz(path)).location, '/signin', path);
});

test('the email’s link opens a page that changes nothing; its button signs in', async () => {
  const t = await setup();
  await t.quiz('/signin', { form: { email: ada.email! } });
  const link = /(https:\/\/quiz\.example\.test\/signin\?[^\s]+)/.exec(t.mailer.sent[0].text)![1];
  const opened = await t.quiz(new URL(link).pathname + new URL(link).search);
  assert.equal(opened.res.status, 200);
  assert.equal(opened.res.headers.get('set-cookie'), null, 'a mail scanner opening it signs nobody in');
  const loginId = /name="login" value="([^"]+)"/.exec(opened.html)![1];
  const token = /name="token" value="([^"]+)"/.exec(opened.html)![1];
  const done = await t.quiz('/signin/link', { form: { login: loginId, token } });
  assert.equal(done.res.status, 303);
  assert.equal(done.location, '/next', 'Ada has a name already: straight to the signs');
  assert.match(done.res.headers.get('set-cookie')!, /^rsm_session=rsm_01JAAAAAAAAAAAAAAAAAAAAAAA_/);
  const again = await t.quiz('/signin/link', { form: { login: loginId, token } });
  assert.equal(again.res.status, 400, 'a link works once');
  assert.ok(again.html.includes('That link has ended'));
});

test('a sign’s id address, in any case, goes to its slug’s with the query kept', async () => {
  const t = await setup();
  for (const [from, to] of [
    [`/signs/${S1}`, '/signs/seven-twelve'],
    [`/signs/${S1.toLowerCase()}`, '/signs/seven-twelve'],
    [`/signs/${S1}/ways`, '/signs/seven-twelve/ways'],
    [`/signs/${S1}/found?way=way-${S1}`, `/signs/seven-twelve/found?way=way-${S1}`],
    [`/signs/${S2}?x=1`, '/signs/unsolved-junction?x=1']
  ]) {
    const moved = await t.quiz(from, { as: 'ben' });
    assert.equal(moved.res.status, 301, from);
    assert.equal(moved.location, to, from);
    assert.equal(moved.res.headers.get('cache-control'), 'no-store', from);
  }
  // Signed out, an id address still goes to the slug's first.
  assert.equal((await t.quiz(`/signs/${S1}`)).location, '/signs/seven-twelve');
  // A slug or id that names no shown sign stays a 404.
  for (const path of ['/signs/nowhere', '/signs/01JS0000000000000000000099', '/signs/nowhere/ways']) {
    assert.equal((await t.quiz(path, { as: 'ben' })).res.status, 404, path);
  }
  // Quiz's pages link signs by slug: the ways link and the form. Skip names the sign by its id.
  const page = await t.quiz('/signs/seven-twelve', { as: 'ben' });
  assert.ok(page.html.includes('action="/signs/seven-twelve/solve"'));
  assert.ok(page.html.includes('href="/signs/seven-twelve/ways"'));
  assert.ok(page.html.includes(`/next?after=${S1}`));
  assert.ok(!page.html.includes(`href="/signs/${S1}`));
});

test('solving: reordered, found too, a new way, your own again, the first way, and bad math', async () => {
  const t = await setup();
  const solve = (slug: string, text: string) => t.quiz(`/signs/${slug}/solve`, { as: 'ben', form: { text } });

  const page = await t.quiz(`/signs/seven-twelve`, { as: 'ben' });
  assert.equal(page.res.status, 200);
  for (const id of [
    'id="solve"',
    'id="typed"',
    'id="pad"',
    'id="math"',
    'id="status"',
    'id="send"',
    'data-v="12"',
    'data-k="del"'
  ]) {
    assert.ok(page.html.includes(id), id);
  }
  assert.ok(page.html.includes('window.RSMCheck') || page.html.includes('RSMCheck'), 'the checker rides along');

  const turned = await solve(S1, '19 = 12 + 7');
  assert.equal(turned.res.status, 409);
  assert.ok(decoded(turned.html).includes('That’s Ada’s way, turned around.'));

  const too = await solve(S1, '7 + 12 = 19');
  assert.equal(too.res.status, 303);
  assert.equal(too.location, `/signs/seven-twelve/found?way=way-${S1}`);
  const tooPage = decoded((await t.quiz(too.location!, { as: 'ben' })).html);
  assert.ok(tooPage.includes('You found it too.'));
  assert.ok(tooPage.includes('Same as Ada'));
  assert.ok(plain(tooPage).includes('Found by Ada, also found by Ben'), 'the dot reads as a comma');
  const coFinds = await t.store.listCoFinds(S1);
  assert.deepEqual(
    coFinds.map((c) => [c.playerId, c.via]),
    [[ben.id, 'quiz']]
  );

  const fresh = await solve(S1, '19 − 12 = 7');
  assert.equal(fresh.res.status, 303);
  const freshPage = decoded((await t.quiz(fresh.location!, { as: 'ben' })).html);
  assert.ok(freshPage.includes('Nobody had that one.'));
  assert.ok(freshPage.includes('Both sides come to 7, and you used all three numbers.'));
  assert.ok(freshPage.includes('The other way on this sign'));

  const mine = await solve(S1, '19 − 12 = 7');
  assert.equal(mine.res.status, 409);
  assert.ok(decoded(mine.html).includes('You found that way already.'));

  const bad = await solve(S1, '7 + 12 = 20');
  assert.equal(bad.res.status, 400);
  assert.ok(bad.html.includes('class="oops"'));
  assert.ok(bad.html.includes('value="7 + 12 = 20"'), 'what was tried stays in the field');

  const unsolved = decoded((await t.quiz(`/signs/unsolved-junction`, { as: 'ben' })).html);
  assert.ok(unsolved.includes('Nobody’s found the math yet'));
  assert.ok(unsolved.includes('Ada posted this one without the math.'));
  const own = decoded((await t.quiz(`/signs/unsolved-junction`, { as: 'ada' })).html);
  assert.ok(!own.includes('you both earn'), 'its poster can’t team up with themselves');
  const first = await solve(S2, '7 + 12 = 19');
  assert.equal(first.res.status, 303);
  const firstPage = decoded((await t.quiz(first.location!, { as: 'ben' })).html);
  assert.ok(firstPage.includes('You found the math.'));
  assert.ok(plain(firstPage).includes('Found by Ada, first way by Ben'));
  assert.ok(firstPage.includes('Tag Team'));

  const solved = decoded((await t.quiz('/solved', { as: 'ben' })).html);
  assert.ok(solved.includes('Signs you’ve solved'));
  assert.ok(solved.includes('First way'));
  assert.ok(solved.includes('New way'), 'Seven Twelve shows its newest solve, the new way');
  assert.ok(solved.includes(`${SITE}/players/ben`), 'Ben’s ways give him a page: linked');
  assert.ok(solved.includes('public page on roadsignmath.xyz'));

  const done = await t.quiz('/next', { as: 'ben' });
  assert.equal(done.res.status, 200, 'both signs solved: nothing left');
  assert.ok(decoded(done.html).includes('You’ve done every sign.'));
});

test('a player’s own signs aren’t drawn, a nameless player gives a name first, and the ways page shows who', async () => {
  const t = await setup();
  const ada1 = await t.quiz('/next', { as: 'ada' });
  assert.equal(ada1.res.status, 200, 'Ada posted both: none to draw');
  assert.ok(decoded(ada1.html).includes('You’ve done every sign.'));
  assert.equal((await t.quiz(`/signs/seven-twelve`, { as: 'pnameless00' })).location, `/name?to=seven-twelve`);
  const ways = decoded((await t.quiz(`/signs/seven-twelve/ways`, { as: 'ben' })).html);
  assert.ok(ways.includes('The ways on this sign'));
  assert.ok(ways.includes('Found by <b>Ada</b>'));
  assert.ok(ways.includes('Looking doesn’t count against you'));
  const missing = await t.quiz('/signs/nowhere', { as: 'ben' });
  assert.equal(missing.res.status, 404);
});

test('a bad cookie is cleared and sends you to sign in; signing out ends the session', async () => {
  const t = await setup();
  const stale = await t.quiz('/solved', { cookie: 'rsm_quiz=rsm_01JBBBBBBBBBBBBBBBBBBBBBBB_nope' });
  assert.equal(stale.location, '/signin');
  assert.match(stale.res.headers.get('set-cookie')!, /rsm_quiz=;.*Max-Age=0/);
  const out = await t.quiz('/signout', { as: 'ben', form: {} });
  assert.equal(out.location, '/');
  assert.equal((await t.quiz('/solved', { as: 'ben' })).location, '/signin');
});

test('draw leaves out the sign just skipped when another is left', () => {
  const a = sign({ id: 'A', title: 'A' });
  const b = sign({ id: 'B', title: 'B' });
  for (const r of [0, 0.5, 0.99]) assert.equal(draw([a, b], 'a', () => r)?.slug, 'b');
  assert.equal(draw([a], 'a')?.slug, 'a', 'the only one left comes back');
  assert.equal(draw([]), undefined);
});

test('the browser’s checker is today’s equation.ts and answers as the server does', () => {
  const source = readFileSync(new URL('../src/domain/equation.ts', import.meta.url));
  assert.equal(
    CHECKER_SOURCE_SHA,
    createHash('sha256').update(source).digest('hex'),
    'run npm run quiz-checker after changing the checker'
  );
  const context: { RSMCheck?: { check: typeof check } } = {};
  runInNewContext(CHECKER_JS.replace(/^var RSMCheck=/, 'this.RSMCheck='), context);
  const browser = context.RSMCheck ?? (runInNewContext(`${CHECKER_JS};RSMCheck`) as { check: typeof check });
  const vectors = JSON.parse(readFileSync(new URL('../contracts/equation-vectors.json', import.meta.url), 'utf8')) as {
    checks: { text: string }[];
    same_way: { a: string; b: string }[];
  };
  const texts = [
    ...vectors.checks.map((v) => v.text),
    ...vectors.same_way.flatMap((v) => [v.a, v.b]),
    '',
    '7 +',
    '1 ÷ 0 = 1'
  ];
  // Compared as JSON: the bundle's objects come from another realm.
  for (const text of texts) assert.equal(JSON.stringify(browser.check(text)), JSON.stringify(check(text)), text);
});

test('a way found too stays off the solved list once its author is blocked', async () => {
  const t = await setup();
  const cy: Player = { ...ben, id: '01JCCCCCCCCCCCCCCCCCCCCCCC', handle: 'cy', name: 'Cy' };
  await addPlayer(t.store, cy);
  // Ada's sign, with a second way by Cy that Ben then finds too.
  await t.store.putWay(
    way(S1, { id: 'way-cy', playerId: cy.id, text: '19 − 12 = 7', createdAt: '2026-01-12T00:00:00.000Z' })
  );
  const too = await t.quiz(`/signs/seven-twelve/solve`, { form: { text: '19 − 12 = 7' }, as: 'ben' });
  assert.equal(too.location, `/signs/seven-twelve/found?way=way-cy`);
  const before = decoded((await t.quiz('/solved', { as: 'ben' })).html);
  assert.ok(before.includes('Seven Twelve') && before.includes('19 − 12 = 7'));
  await t.store.putBlock({ playerId: ben.id, blockedId: cy.id, createdAt: '2026-01-13T00:00:00.000Z' });
  const after = decoded((await t.quiz('/solved', { as: 'ben' })).html);
  assert.ok(!after.includes('19 − 12 = 7'), 'Cy’s way is hidden from Ben');
  assert.ok(!after.includes('Seven Twelve'), 'and Ben solved it only by finding that way too');
  const next = await t.quiz('/next', { as: 'ben' });
  assert.equal(next.location, `/signs/unsolved-junction`, 'it isn’t drawn for him again either');
});

test('someone was first in a way the player can’t see: said, never named, and never called first', async () => {
  const t = await setup();
  const cy: Player = { ...ben, id: '01JCCCCCCCCCCCCCCCCCCCCCCC', handle: 'cy', name: 'Cyrus' };
  await addPlayer(t.store, cy);
  await t.store.putBlock({ playerId: ben.id, blockedId: cy.id, createdAt: '2026-01-12T00:00:00.000Z' });
  await t.store.putWay(
    way(S2, { id: 'way-cy', playerId: cy.id, text: '19 − 12 = 7', createdAt: '2026-01-13T00:00:00.000Z' })
  );
  const read = async (path: string) => {
    const html = plain(decoded((await t.quiz(path, { as: 'ben' })).html));
    assert.doesNotMatch(html, /Cyrus/, path);
    return html;
  };
  const page = await read('/signs/unsolved-junction');
  assert.ok(page.includes('Someone found a way on this sign before you.'));
  assert.doesNotMatch(page, /Nobody’s found the math yet|Tag Team/);

  // The same math as theirs.
  const same = await t.quiz('/signs/unsolved-junction/solve', { form: { text: '19 − 12 = 7' }, as: 'ben' });
  const before = await read(same.location!);
  assert.ok(before.includes('That works!') && before.includes('Someone found this way before you.'));
  // Another player's link to it says nothing: it goes to the sign.
  const others = await t.quiz('/signs/seven-twelve/found?way=way-cy', { as: 'ben' });
  assert.equal(others.location, '/signs/seven-twelve');

  // Theirs in another order: refused as any reordering is.
  const turned = await t.quiz('/signs/unsolved-junction/solve', { form: { text: '7 = 19 − 12' }, as: 'ben' });
  assert.equal(turned.res.status, 409);
  assert.doesNotMatch(turned.html, /Cyrus/);

  // Another way: new, but not the first.
  const other = await t.quiz('/signs/unsolved-junction/solve', { form: { text: '7 + 12 = 19' }, as: 'ben' });
  const found = await read(other.location!);
  assert.ok(found.includes('Nobody had that one.') && found.includes('New way'));
  assert.doesNotMatch(found, /You found the math|First way|first way by/);
  assert.doesNotMatch(await read('/solved'), /First way/);
  assert.doesNotMatch(await read('/signs/unsolved-junction/ways'), /the first way/);
});

/** Just enough DOM for the keypad: elements that keep their text, classes and listeners. */
class FakeElement {
  dataset: Record<string, string>;
  hidden = false;
  disabled = false;
  required = true;
  value = '';
  textContent = '';
  className = '';
  tagName = 'DIV';
  readonly classes = new Set<string>();
  readonly classList = {
    toggle: (name: string, on: boolean) => (on ? this.classes.add(name) : this.classes.delete(name))
  };
  private readonly listeners: Record<string, ((e: unknown) => void)[]> = {};
  constructor(dataset: Record<string, string> = {}) {
    this.dataset = dataset;
  }
  addEventListener(type: string, f: (e: unknown) => void) {
    (this.listeners[type] ??= []).push(f);
  }
  append(...children: FakeElement[]) {
    this.textContent += children.map((c) => c.textContent).join(' ');
  }
  setAttribute() {}
  click() {
    for (const f of this.listeners.click ?? []) f({});
  }
}

function keypad(values: string[], typed = '') {
  const tiles = values.map((v) => new FakeElement({ v }));
  const keys = ['+', '−', '×', '÷', '=', '(', ')', 'del'].map((k) => new FakeElement({ k }));
  const field = new FakeElement();
  field.value = typed;
  const pad = Object.assign(new FakeElement(), {
    querySelectorAll: (sel: string) => (sel === '[data-v]' ? tiles : keys)
  });
  const form = Object.assign(new FakeElement(), { querySelector: () => field });
  const els: Record<string, FakeElement> = {
    solve: form,
    pad,
    math: new FakeElement(),
    status: new FakeElement(),
    send: new FakeElement(),
    typed: new FakeElement()
  };
  const context: Record<string, unknown> = {
    document: {
      getElementById: (id: string) => els[id],
      createElement: () => new FakeElement(),
      addEventListener: () => {}
    }
  };
  runInNewContext(`${CHECKER_JS};this.window={RSMCheck:RSMCheck};`, context);
  runInNewContext(KEYPAD_JS, context);
  const key = (k: string) => keys.find((e) => e.dataset.k === k)!.click();
  return { tiles, key, field, status: els.status, send: els.send };
}

test('the keypad never runs two tiles together, and holds Send for math the sign can’t make', () => {
  const pad = keypad(['1', '2', '12']);
  pad.tiles[0].click();
  pad.tiles[1].click();
  assert.equal(pad.field.value, '1', 'a tile straight after a tile is refused: 1 and 2 aren’t 12');
  pad.key('+');
  pad.tiles[1].click();
  pad.key('=');
  pad.tiles[2].click();
  assert.equal(pad.field.value, '1 + 2 = 12');
  assert.equal(pad.send.disabled, true);
  pad.key('del');
  pad.key('del');
  pad.key('×');
  pad.key('(');
  pad.tiles[2].click();
  pad.key('÷');
  pad.key('(');
  assert.equal(pad.field.value, '1 + 2 × (12 ÷ (');
  assert.equal(pad.send.disabled, true);

  const works = keypad(['7', '12', '19']);
  works.tiles[0].click();
  works.key('+');
  works.tiles[1].click();
  works.key('=');
  works.tiles[2].click();
  assert.equal(works.field.value, '7 + 12 = 19');
  assert.equal(works.send.disabled, false);
  assert.ok(works.status.textContent.includes('It works: both sides are 19.'));

  // True math that leaves a number out holds Send and names it (Jamie, 2026-11-12).
  const short = keypad(['2', '2', '4', '8']);
  short.tiles[0].click();
  short.key('+');
  short.tiles[1].click();
  short.key('=');
  short.tiles[2].click();
  assert.equal(short.field.value, '2 + 2 = 4');
  assert.equal(short.send.disabled, true);
  assert.ok(short.status.textContent.includes('Now use every number: 8 is left out.'));

  // The keypad's guard is the server's own count of the sign's numbers.
  const context: {
    RSMCheck?: { numbersNotOnSign: typeof numbersNotOnSign; numbersLeftOut: typeof numbersLeftOut };
  } = {};
  runInNewContext(`${CHECKER_JS};this.RSMCheck=RSMCheck;`, context);
  for (const [used, on] of [
    [
      ['12', '12'],
      ['1', '2', '12']
    ],
    [
      ['7', '12', '19'],
      ['7', '12', '19']
    ],
    [['1.50'], ['1.5']]
  ])
    assert.equal(
      JSON.stringify([context.RSMCheck!.numbersNotOnSign(used, on), context.RSMCheck!.numbersLeftOut(used, on)]),
      JSON.stringify([numbersNotOnSign(used, on), numbersLeftOut(used, on)])
    );
});

// ---- Your profile

const jpeg = (color = '#f2b300') =>
  sharp({ create: { width: 300, height: 120, channels: 3, background: color } })
    .jpeg()
    .toBuffer();

const upload = async (bytes: Buffer | string, type = 'image/jpeg') => {
  const form = new FormData();
  form.set('photo', new Blob([bytes], { type }), 'me.jpg');
  return form;
};

test('a player’s profile photo shows in Quiz’s header and beside their ways; without one, their letter', async () => {
  const t = await setup();
  await t.store.setAvatar(ada.id, 'av-ada');
  const mine = await t.quiz('/solved', { as: 'ada' });
  assert.ok(mine.html.includes(`<a class="me" href="/profile"`), 'the header leads to the profile');
  assert.ok(mine.html.includes(`<img src="${SITE}/p/av-ada/thumb.jpg" alt=""/>`), 'her photo, from the site');
  const ways = await t.quiz(`/signs/seven-twelve/ways`, { as: 'ben' });
  assert.ok(ways.html.includes(`${SITE}/p/av-ada/thumb.jpg`), 'Ada’s face beside her way');
  const header = /<header[\s\S]*?<\/header>/.exec(ways.html)![0];
  assert.ok(!header.includes('/p/'), 'Ben has no photo');
  assert.match(plain(header), /Your profile ?B$/, 'so his letter shows');
  const profile = await t.quiz('/profile', { as: 'ada' });
  assert.ok(profile.html.includes(`${SITE}/p/av-ada/large.jpg`), 'drawn big, the large size');
});

test('the profile: name, bio, email only she sees, her page, and edits that keep what was typed', async () => {
  const t = await setup();
  assert.equal((await t.quiz('/profile')).location, '/signin', 'signed out, sign in first');
  const { res, html } = await t.quiz('/profile', { as: 'ada' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = decoded(plain(html));
  assert.ok(text.includes('Your profile'));
  assert.ok(html.includes('value="Ada"') && html.includes('value="Counts everything."'));
  assert.ok(text.includes('ada@example.com') && text.includes('Only you see your email.'));
  assert.ok(html.includes(`href="${SITE}/players/ada"`), 'her page on the site');
  assert.ok(html.includes('action="/profile/photo"') && html.includes('enctype="multipart/form-data"'));
  assert.ok(html.includes('action="/signout"') && html.includes('href="/profile/delete"'));
  assert.ok(!html.includes('href="/profile/photo/remove"'), 'no photo, nothing to remove');
  assert.ok(!html.includes('role="status"'));

  const ben = decoded(plain((await t.quiz('/profile', { as: 'ben' })).html));
  assert.ok(ben.includes('Your page on roadsignmath.xyz starts with the first way you find.'));
  assert.ok(
    !(await t.quiz('/profile', { as: 'ben' })).html.includes('/players/01JBBBBBBBBBBBBBBBBBBBBBBB'),
    'no link to a page not there'
  );
  const benSolved = (await t.quiz('/solved', { as: 'ben' })).html;
  assert.ok(!benSolved.includes('/players/01JBBBBBBBBBBBBBBBBBBBBBBB'), 'nor from the solved list');

  const saved = await t.quiz('/profile', { as: 'ada', form: { name: 'Ada Lovelace', bio: '' } });
  assert.equal(saved.res.status, 303);
  assert.equal(saved.location, '/profile?done=saved');
  const now = (await t.store.getPlayer(ada.id))!;
  assert.equal(now.name, 'Ada Lovelace');
  assert.ok(!now.bio, 'an empty bio takes it away');
  assert.equal(now.handle, 'ada', 'the page’s address stays');
  assert.ok((await t.quiz('/profile?done=saved', { as: 'ada' })).html.includes('Saved.'));
  assert.ok(!(await t.quiz('/profile?done=nope', { as: 'ada' })).html.includes('role="status"'));

  const blank = await t.quiz('/profile', { as: 'ada', form: { name: '  ', bio: 'Still counting.' } });
  assert.equal(blank.res.status, 400);
  assert.ok(blank.html.includes('Name is 1 to 40 characters.'));
  assert.ok(blank.html.includes('value="Still counting."'), 'what she typed stays');
  assert.equal((await t.store.getPlayer(ada.id))!.name, 'Ada Lovelace', 'nothing changed');
});

test('the profile’s website and home: saved through the moderator, refused in its words', async () => {
  const t = await setup();
  const form = (await t.quiz('/profile', { as: 'ada' })).html;
  assert.ok(form.includes('<label for="web">Website</label>') && form.includes('name="website"'));
  assert.ok(form.includes('<label for="home">Home</label>') && form.includes('name="home"'));
  const saved = await t.quiz('/profile', {
    as: 'ada',
    form: { name: 'Ada', bio: 'Counts everything.', website: 'ada.example.com', home: 'Testville' }
  });
  assert.equal(saved.location, '/profile?done=saved');
  assert.deepEqual(t.moderator.profiles, [{ website: 'https://ada.example.com/', home: 'Testville' }]);
  const shown = (await t.quiz('/profile', { as: 'ada' })).html;
  assert.ok(shown.includes('<a href="https://ada.example.com/" rel="nofollow ugc noopener">ada.example.com</a>'));
  assert.ok(shown.includes('value="Testville"'));

  t.moderator.profile = { verdict: 'hold', reason: 'That website is an advertisement.' };
  const refused = await t.quiz('/profile', {
    as: 'ada',
    form: { name: 'Ada', bio: 'Counts everything.', website: 'shop.example.com', home: 'Testville' }
  });
  assert.equal(refused.res.status, 422);
  assert.ok(decoded(refused.html).includes('That website is an advertisement.'));
  assert.ok(refused.html.includes('value="shop.example.com"'), 'what she typed stays');
  assert.equal((await t.store.getPlayer(ada.id))!.website, 'https://ada.example.com/');

  t.moderator.profile = 'unavailable';
  const down = await t.quiz('/profile', { as: 'ada', form: { name: 'Ada', bio: 'New', website: '', home: '' } });
  assert.equal(down.res.status, 503);
  assert.ok(decoded(down.html).includes('Our moderator couldn’t look just now. Try again in a minute.'));
});

test('Quiz’s name step goes through the moderator too', async () => {
  const t = await setup();
  t.moderator.profile = { verdict: 'hold', reason: 'That name is a slur.' };
  const refused = await t.quiz('/name', { as: 'pnameless00', form: { name: 'Bad Word' } });
  assert.equal(refused.res.status, 422);
  assert.ok(decoded(refused.html).includes('That name is a slur.'));
  assert.equal((await t.store.getPlayer(nameless.id))!.name, '');
  t.moderator.profile = { verdict: 'ok', reason: '' };
  assert.equal((await t.quiz('/name', { as: 'pnameless00', form: { name: 'Pat' } })).location, '/next');
  assert.deepEqual(t.moderator.profiles, [{ name: 'Bad Word' }, { name: 'Pat' }]);
});

test('a profile photo: set through the moderator, refused in its words, replaced, removed after asking', async () => {
  const t = await setup();
  const set = await t.quiz('/profile/photo', { as: 'ben', upload: await upload(await jpeg()) });
  assert.equal(set.res.status, 303);
  assert.equal(set.location, '/profile?done=photo');
  assert.equal(t.moderator.avatars.length, 1, 'Claude looked first');
  const first = (await t.store.getPlayer(ben.id))!.avatar!;
  assert.ok(first);
  const large = (await t.photos.get(first, 'large', 'shown'))!;
  assert.deepEqual(
    [(await sharp(large).metadata()).width, (await sharp(large).metadata()).height],
    [512, 512],
    'cropped square'
  );
  const shown = await t.quiz('/profile?done=photo', { as: 'ben' });
  assert.ok(shown.html.includes('Your new photo is up.'));
  assert.ok(shown.html.includes(`${SITE}/p/${first}/thumb.jpg`));
  assert.ok(shown.html.includes('href="/profile/photo/remove"'));

  t.moderator.avatar = { verdict: 'hold', reason: 'That one can’t be your photo.' };
  const refused = await t.quiz('/profile/photo', { as: 'ben', upload: await upload(await jpeg('#b01c33')) });
  assert.equal(refused.res.status, 422);
  assert.ok(decoded(refused.html).includes('That one can’t be your photo.'));
  t.moderator.avatar = 'unavailable';
  const down = await t.quiz('/profile/photo', { as: 'ben', upload: await upload(await jpeg('#b01c33')) });
  assert.equal(down.res.status, 503);
  assert.ok(decoded(down.html).includes('Try again in a minute.'));
  assert.equal((await t.store.getPlayer(ben.id))!.avatar, first, 'neither changed it');

  const notPhoto = await t.quiz('/profile/photo', { as: 'ben', upload: await upload('hello', 'text/plain') });
  assert.equal(notPhoto.res.status, 400);
  assert.ok(notPhoto.html.includes('Send a JPEG, PNG or WebP photo.'));
  const none = await t.quiz('/profile/photo', { as: 'ben', upload: new FormData() });
  assert.equal(none.res.status, 400);
  assert.ok(none.html.includes('Choose a photo first.'));

  t.moderator.avatar = { verdict: 'ok', reason: '' };
  await t.quiz('/profile/photo', { as: 'ben', upload: await upload(await jpeg('#004c80')) });
  const second = (await t.store.getPlayer(ben.id))!.avatar!;
  assert.notEqual(second, first);
  assert.equal(await t.photos.get(first, 'large', 'shown'), undefined, 'the photo it replaced is gone');

  const asking = await t.quiz('/profile/photo/remove', { as: 'ben' });
  assert.equal(asking.res.status, 200);
  assert.ok(asking.html.includes('Remove your profile photo?'));
  assert.equal((await t.store.getPlayer(ben.id))!.avatar, second, 'asking changes nothing');
  const removed = await t.quiz('/profile/photo/remove', { as: 'ben', form: {} });
  assert.equal(removed.location, '/profile?done=removed');
  assert.equal((await t.store.getPlayer(ben.id))!.avatar, undefined);
  // Past the day's ceiling on moderator calls across all players: the same 503, nothing changed.
  for (let i = 0; i < LIMITS.moderatorCallsADay; i++) await t.store.bump(MODERATOR_CALLS, 86400, nowSeconds());
  const asked = t.moderator.avatars.length;
  const ceiling = await t.quiz('/profile/photo', { as: 'ben', upload: await upload(await jpeg('#b01c33')) });
  assert.equal(ceiling.res.status, 503);
  assert.ok(decoded(ceiling.html).includes('Our moderator is busy today. Try again tomorrow.'));
  assert.equal(t.moderator.avatars.length, asked, 'the moderator wasn’t asked');
  assert.equal((await t.store.getPlayer(ben.id))!.avatar, undefined, 'nor did the ceiling');
  assert.equal(await t.photos.get(second, 'large', 'shown'), undefined);
  assert.equal((await t.quiz('/profile/photo/remove', { as: 'ben' })).location, '/profile', 'none left to remove');
});

test('sign out from the profile ends the session', async () => {
  const t = await setup();
  const out = await t.quiz('/signout', { as: 'ada', form: {} });
  assert.equal(out.location, '/');
  assert.match(out.res.headers.get('set-cookie')!, /rsm_quiz=;.*Max-Age=0/);
  assert.equal((await t.quiz('/profile', { as: 'ada' })).location, '/signin');
});

test('Delete my account: asked first, then everything goes, the newsletter too, and the cookie', async () => {
  const t = await setup();
  await t.newsletter.add(ada.email!);
  await t.store.setAvatar(ada.id, 'av-ada');
  const asking = await t.quiz('/profile/delete', { as: 'ada' });
  assert.equal(asking.res.status, 200);
  assert.ok(
    decoded(plain(asking.html)).includes(
      'This deletes your account and everything it made: the 2 signs you posted (with every way found on them)'
    )
  );
  assert.ok(await t.store.getPlayer(ada.id), 'asking changes nothing');
  assert.ok(
    decoded(plain((await t.quiz('/profile/delete', { as: 'ben' })).html)).includes(
      'everything it made: the ways you found, your name'
    )
  );

  const gone = await t.quiz('/profile/delete', { as: 'ada', form: {} });
  assert.equal(gone.res.status, 303);
  assert.equal(gone.location, '/deleted');
  assert.match(gone.res.headers.get('set-cookie')!, /rsm_quiz=;.*Max-Age=0/);
  assert.equal(await t.store.getPlayer(ada.id), undefined);
  assert.deepEqual(await t.store.allSigns(), [], 'her signs went with her');
  assert.ok(!t.newsletter.list.has(ada.email!), 'she left the newsletter');
  assert.ok(decoded((await t.quiz('/deleted')).html).includes('Your account is deleted'));
  assert.equal((await t.quiz('/solved', { as: 'ada' })).location, '/signin', 'her session is gone');
});

test('every profile change must come from Quiz’s own pages', async () => {
  const t = await setup();
  await t.store.setAvatar(ada.id, 'av-ada');
  const evil = { as: 'ada', origin: 'https://evil.example' };
  for (const [path, init] of [
    ['/profile', { form: { name: 'Mallory', bio: 'gotcha' } }],
    ['/profile/photo', { upload: await upload(await jpeg()) }],
    ['/profile/photo/remove', { form: {} }],
    ['/profile/delete', { form: {} }]
  ] as const) {
    const refused = await t.quiz(path, { ...evil, ...init });
    assert.equal(refused.res.status, 400, path);
    assert.ok(decoded(refused.html).includes('That didn’t come from Quiz'), path);
    const bare = await t.quiz(path, { as: 'ada', origin: null, ...init });
    assert.equal(bare.res.status, 400, `${path} with no Origin`);
  }
  const still = (await t.store.getPlayer(ada.id))!;
  assert.equal(still.name, 'Ada');
  assert.equal(still.avatar, 'av-ada');
  assert.equal(t.moderator.avatars.length, 0);
});

test('/privacy and /support say Quiz has Delete my account too', async () => {
  const t = await setup();
  const privacy = decoded(plain(await (await t.app.request('/privacy')).text()));
  assert.ok(privacy.includes('Delete my account, in the app or on your profile in Quiz, removes them too.'));
  assert.ok(
    privacy.includes('Delete my account, in the app’s settings or on your profile in Quiz, deletes your account')
  );
  const support = decoded(plain(await (await t.app.request('/support')).text()));
  assert.ok(support.includes('In Quiz, choose your picture at the top of any page to open your profile'));
});

// ---- Polish (wave 0, 2026-11-12)

test('every photo of the sign, whole, each opening large over the page', async () => {
  const t = await setup();
  const two = sign({
    id: '01JS0000000000000000000003',
    title: 'Two Shots',
    postedBy: ben.id,
    finders: [{ playerId: ben.id, name: ben.name, role: 'found' }],
    photos: [
      { id: 'ph-two-a', width: 1600, height: 1200, alt: 'The sign from the road' },
      { id: 'ph-two-b', width: 1200, height: 1600, alt: 'The sign up close' }
    ]
  });
  await t.store.putSign(two);
  const page = await t.quiz('/signs/two-shots', { as: 'ada' });
  assert.equal(page.res.status, 200);
  for (const id of ['ph-two-a', 'ph-two-b']) {
    assert.ok(page.html.includes(`<a class="ph" href="${SITE}/p/${id}/large.jpg" data-zoom="">`), id);
  }
  assert.ok(page.html.includes('class="gallery many"'));
  assert.ok(page.html.includes('Enlarge photo 2 of 2: '));
  assert.ok(page.html.includes('<dialog id="zoom" class="zoom" aria-label="Photo">'));
  assert.ok(page.html.includes('aria-label="Close the photo"'));
  assert.ok(page.html.includes(PHOTOS_JS.slice(0, 40)), 'the enlarging script rides along');
  assert.match(page.html, /\.photo \{[^}]*object-fit: contain/, 'never cropped');
  assert.doesNotMatch(page.html, /\.photo \{[^}]*object-fit: cover/);

  // The script: a tap opens the large copy in the dialog; closing gives focus back to the photo.
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const on = (el: Record<string, unknown>, type: string) => (f: (e: unknown) => void) =>
    (listeners[`${el.name as string}:${type}`] ??= []).push(f);
  const big: Record<string, unknown> = { name: 'big', src: '', alt: '', removeAttribute: (a: string) => (big[a] = '') };
  const shown = { alt: 'The sign up close' };
  let focused = false;
  const link: Record<string, unknown> = {
    name: 'link',
    href: `${SITE}/p/ph-two-b/large.jpg`,
    focus: () => (focused = true)
  };
  link.querySelector = () => shown;
  link.addEventListener = (type: string, f: (e: unknown) => void) => on(link, type)(f);
  let open = false;
  const box: Record<string, unknown> = { name: 'box', querySelector: () => big };
  box.showModal = () => (open = true);
  box.close = () => {
    open = false;
    for (const f of listeners['box:close'] ?? []) f({});
  };
  box.addEventListener = (type: string, f: (e: unknown) => void) => on(box, type)(f);
  runInNewContext(PHOTOS_JS, {
    document: { getElementById: () => box, querySelectorAll: () => [link] }
  });
  let prevented = false;
  for (const f of listeners['link:click']) f({ preventDefault: () => (prevented = true) });
  assert.ok(prevented && open);
  assert.equal(big.src, `${SITE}/p/ph-two-b/large.jpg`);
  assert.equal(big.alt, 'The sign up close');
  for (const f of listeners['box:click']) f({ target: big });
  assert.equal(open, false, 'a tap on the photo closes it');
  assert.ok(focused, 'focus goes back to the photo');
  assert.equal(big.src, '');
});

test('a new player’s first signs are small ones; then every sign is in the draw', () => {
  const nums = (n: number) => Array.from({ length: n }, (_, i) => ({ value: String(i + 1), text: String(i + 1) }));
  const big = sign({ id: 'BIG', title: 'Big', numbers: nums(7) });
  const small = sign({ id: 'SMALL', title: 'Small', numbers: nums(3) });
  const one = sign({ id: 'ONE', title: 'One', numbers: nums(1) });
  assert.deepEqual(
    smallFirst([big, small, one], 0).map((s) => s.id),
    ['SMALL'],
    'two to four numbers first'
  );
  assert.deepEqual(
    smallFirst([big, small], FIRST_SIGNS - 1).map((s) => s.id),
    ['SMALL']
  );
  assert.deepEqual(
    smallFirst([big, small], FIRST_SIGNS).map((s) => s.id),
    ['BIG', 'SMALL'],
    'after ten, all'
  );
  assert.deepEqual(
    smallFirst([big, one], 0).map((s) => s.id),
    ['BIG', 'ONE'],
    'no small ones left: all'
  );
  assert.deepEqual(
    smallFirst([big, small], 0, 'small').map((s) => s.id),
    ['BIG', 'SMALL'],
    'the only small one was just skipped: another sign instead'
  );
});

test('Quiz pages name the site’s Home card, never a sign’s (its card shows the answer)', async () => {
  const t = await setup();
  const home = await t.app.request('/', { headers: { 'X-RSM-Front': 'site' } });
  const card = /<meta property="og:image" content="([^"]+)"/.exec(await home.text())![1];
  assert.match(card, /^https:\/\/cards\.thingelstad\.com\/rsm\/index\.png\?v=[0-9a-f]{10}$/);
  for (const [path, as] of [
    ['/', undefined],
    ['/signin', undefined],
    ['/signs/seven-twelve', 'ben'],
    ['/profile', 'ben']
  ] as const) {
    const { html } = await t.quiz(path, { as });
    assert.ok(html.includes(`<meta property="og:image" content="${card}"/>`), path);
    assert.ok(html.includes('<meta property="og:image:width" content="1200"/>'), path);
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image"/>'), path);
    assert.match(html, /<meta property="og:title" content="[^"]+"\/>/, path);
    assert.ok(html.includes('<meta property="og:site_name" content="Road Sign Math Quiz"/>'), path);
    assert.ok(!html.includes('/rsm/signs/'), `${path}: no sign card`);
  }
});

test('the logo and the profile keep the sign in progress; Skip and Next still draw', async () => {
  const t = await setup();
  const page = await t.quiz('/signs/seven-twelve', { as: 'ben' });
  assert.ok(page.html.includes('<a class="brand" href="/signs/seven-twelve"'), 'the logo goes back to this sign');
  assert.ok(page.html.includes('href="/profile?at=seven-twelve"'));
  const profile = await t.quiz('/profile?at=seven-twelve', { as: 'ben' });
  assert.ok(profile.html.includes('<a class="brand" href="/signs/seven-twelve"'));
  assert.ok(profile.html.includes('href="/solved?at=seven-twelve"'));
  assert.ok(profile.html.includes('<a class="txt" href="/signs/seven-twelve"'), 'Back to the signs: this one');
  const solved = await t.quiz('/solved?at=seven-twelve', { as: 'ben' });
  assert.ok(solved.html.includes('<a class="txt" href="/signs/seven-twelve"'));
  for (const bad of ['//evil.example', '../x']) {
    const p = await t.quiz(`/profile?at=${encodeURIComponent(bad)}`, { as: 'ben' });
    assert.ok(p.html.includes('<a class="brand" href="/"'), bad);
  }
  assert.ok(page.html.includes(`href="/next?after=${S1}"`), 'Skip draws another');
});

test('editing the profile keeps the sign in progress', async () => {
  const t = await setup();
  const profile = await t.quiz('/profile?at=seven-twelve', { as: 'ben' });
  assert.ok(profile.html.includes('action="/profile?at=seven-twelve"'));
  assert.ok(profile.html.includes('action="/profile/photo?at=seven-twelve"'));
  assert.ok(profile.html.includes('href="/profile/delete?at=seven-twelve"'));
  const saved = await t.quiz('/profile?at=seven-twelve', { as: 'ben', form: { name: 'Ben', bio: 'On the road.' } });
  assert.equal(saved.location, '/profile?done=saved&at=seven-twelve');
  const blank = await t.quiz('/profile?at=seven-twelve', { as: 'ben', form: { name: ' ', bio: '' } });
  assert.ok(blank.html.includes('<a class="txt" href="/signs/seven-twelve"'), 'a refused edit keeps it too');
  const asking = await t.quiz('/profile/delete?at=seven-twelve', { as: 'ben' });
  assert.ok(asking.html.includes('action="/profile/delete?at=seven-twelve"'));
  assert.ok(asking.html.includes('href="/profile?at=seven-twelve"'), 'Keep it goes back with the sign');
  const bad = await t.quiz(`/profile?at=${encodeURIComponent('//evil.example')}`, {
    as: 'ben',
    form: { name: 'Ben', bio: '' }
  });
  assert.equal(bad.location, '/profile?done=saved', 'an unchecked sign is dropped');
});

test('a sign taken down mid-play says so plainly and offers another', async () => {
  const t = await setup();
  assert.equal((await t.quiz('/signs/seven-twelve', { as: 'ben' })).res.status, 200);
  await t.store.updateSign(S1, { visibility: 'hidden' });
  const look = await t.quiz('/signs/seven-twelve', { as: 'ben' });
  assert.equal(look.res.status, 404);
  assert.ok(decoded(look.html).includes('This sign isn’t here any more'));
  assert.ok(look.html.includes('href="/next?after=seven-twelve"'));
  assert.ok(look.html.includes('Try another sign'));
  const send = await t.quiz('/signs/seven-twelve/solve', { as: 'ben', form: { text: '19 − 12 = 7' } });
  assert.equal(send.res.status, 404);
  assert.ok(decoded(send.html).includes('Your math wasn’t sent.'));
});

test('the cookie is sent again as the session slides, so the browser’s copy never ends first', async () => {
  const t = await setup();
  // The fixture's session ends in an hour: the cookie is re-sent to end with it.
  const first = await t.quiz('/next', { as: 'ben' });
  const max = Number(/Max-Age=(\d+)/.exec(first.res.headers.get('set-cookie') ?? '')?.[1]);
  assert.ok(max > 3500 && max <= 3600, String(max));
  // The site's sign-in is open: one cookie for the site and Quiz, for the domain.
  assert.match(
    first.res.headers.get('set-cookie')!,
    /^rsm_session=rsm_[^;]*; Max-Age=\d+; Domain=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax/
  );
  // Once the session is pushed back, the cookie follows it.
  const hash = createHash('sha256').update('ben'.padEnd(43, 'x')).digest('hex');
  const stored = (await t.store.getSession(ben.id, hash))!;
  await t.store.putSession({ ...stored, lastUsedAt: '2026-01-01T00:00:00.000Z' });
  const slid = await t.quiz('/next', { as: 'ben' });
  const after = Number(/Max-Age=(\d+)/.exec(slid.res.headers.get('set-cookie') ?? '')?.[1]);
  assert.ok(after > SESSION_IDLE - 60 && after <= SESSION_IDLE, String(after));
});

test('a reordered way names what was swapped, keeps the attempt, and the page has one live region', async () => {
  const t = await setup();
  const turned = await t.quiz('/signs/seven-twelve/solve', { as: 'ben', form: { text: '12 + 7 = 19' } });
  assert.equal(turned.res.status, 409);
  const html = decoded(turned.html);
  assert.ok(html.includes('That’s Ada’s way, turned around.'));
  assert.ok(html.includes('You swapped 7 and 12.'));
  assert.ok(html.includes('value="12 + 7 = 19"'), 'the attempt stays');
  assert.ok(html.includes('data-said="That’s Ada’s way, turned around. You swapped 7 and 12."'));
  assert.ok(html.includes('Your math is still here'));
  const live = html.match(/aria-live=|role="status"|role="alert"/g) ?? [];
  assert.equal(live.length, 2, 'the status line’s role and aria-live, on one element');
  assert.equal((html.match(/<div id="status"[^>]*role="status" aria-live="polite"/g) ?? []).length, 1);
  assert.ok(html.includes('Tap the numbers and operators to build the math.'));
  assert.ok(html.includes('the operators + − × ÷'));
  assert.match(html, /\.k \{[^}]*touch-action: manipulation/);
  assert.match(html, /\.nt \{[^}]*touch-action: manipulation/);
  assert.match(html, /\.foot a \{[^}]*min-height: 44px/);

  const bad = decoded((await t.quiz('/signs/seven-twelve/solve', { as: 'ben', form: { text: '7 + 12 = 20' } })).html);
  assert.equal(
    (bad.match(/aria-live=|role="status"|role="alert"/g) ?? []).length,
    2,
    'an error is read by the status too'
  );
});

test('what a reordering swapped, in words', () => {
  assert.equal(whatSwapped('12 + 7 = 19', '7 + 12 = 19'), 'You swapped 7 and 12.');
  assert.equal(whatSwapped('19 = 7 + 12', '7 + 12 = 19'), 'You put the two sides of the = the other way round.');
  assert.equal(
    whatSwapped('19 = 12 + 7', '7 + 12 = 19'),
    'You put the two sides of the = the other way round and swapped 7 and 12.'
  );
  assert.equal(whatSwapped('5 + 4 + 3 = 12', '3 + 4 + 5 = 12'), 'You swapped 3 and 5.');
  assert.equal(whatSwapped('4 + 5 + 3 = 12', '3 + 4 + 5 = 12'), 'You moved 3, 4 and 5 around.');
  assert.equal(whatSwapped('(1 + 2) + 3 = 6', '1 + 2 + 3 = 6'), 'The only difference is brackets that change nothing.');
  assert.equal(whatSwapped('7 − 4 = 3', '7 − 3 = 4'), undefined, 'not the same way');
  // A do-nothing identity (Jamie, 2026-11-12) is the same way, but none of these words fit it.
  assert.equal(whatSwapped('−(−7) + 12 = 19', '7 + 12 = 19'), undefined);
  assert.equal(whatSwapped('12 + 7 = 19^1', '7 + 12 = 19'), undefined);
});

test('a way that only adds a do-nothing identity gets the turned-around answer, with no swap named', async () => {
  const t = await setup();
  const twin = await t.quiz('/signs/seven-twelve/solve', { as: 'ben', form: { text: '−(−7) + 12 = 19' } });
  assert.equal(twin.res.status, 409);
  const html = decoded(twin.html);
  assert.ok(html.includes('data-said="That’s Ada’s way, turned around."'));
  assert.ok(!html.includes('The only difference is brackets'));
  assert.ok(html.includes('value="−(−7) + 12 = 19"'), 'the attempt stays');
});

test('the keypad puts the attempt back as tiles and operators', () => {
  const pad = keypad(['7', '12', '19'], '12 + 7 = 19');
  assert.equal(pad.field.value, '12 + 7 = 19');
  assert.equal(pad.send.disabled, false);
  assert.equal(pad.tiles[1].classes.has('used'), true);
  pad.key('del');
  assert.equal(pad.field.value, '12 + 7 =');
  const stray = keypad(['7', '12', '19'], '7 + 7 = 14');
  assert.equal(stray.field.value, '', 'math the tiles can’t make starts empty');
});
