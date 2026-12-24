// The `/api/v1` API on Hono. Every answer carries `API-Version`; every error is
// `{"error": {"code", "message"}}`. Public reads are cached for a minute at the edge (the
// website's pages longer: src/edge-cache.ts); a reader with a token also sees their own held signs
// and not the players they blocked.

import { Hono, type Context } from 'hono';
import { catalog, earnedBadges, newlyEarned, type Earned } from '../domain/badges.ts';
import { normalizeNumber } from '../domain/equation.ts';
import { signComplexity } from '../domain/complexity.ts';
import { miles } from '../domain/geo.ts';
import { similarSigns } from '../posting/similar.ts';
import type { Sign, Way } from '../domain/types.ts';
import type { TurnstileConfig } from '../auth/turnstile.ts';
import type { Store } from '../store/store.ts';
import { API_VERSION, LIMITS, ROUTES } from './contract.ts';
import { PageChanges, type EdgeCache } from '../edge-cache.ts';
import { ApiError, fail, STATUS } from './errors.ts';
import { newsletterAtSignIn, removeAvatar, removePlayer, setAvatar, updateMe } from '../auth/account.ts';
import { finishSignIn, network, signOut, startSignIn, viewerFor, type Viewer } from '../auth/auth.ts';
import { myActivity } from '../activity.ts';
import { sendFeedback } from '../feedback.ts';
import { mailDuplicate, mailPlayerReport, mailReport } from '../reports.ts';
import { HeartCounts, heartView, setHeart } from '../hearts.ts';
import type { Mailer } from '../mail/mailer.ts';
import type { Moderator } from '../moderation/moderator.ts';
import type { PhotoStore } from '../photos.ts';
import { TinylyticsUnavailable, VIEW_PATH, type Tinylytics } from '../tinylytics.ts';
import type { Newsletter } from '../newsletter.ts';
import { nowSeconds } from '../store/store.ts';
import { bodyUpTo, limit } from './input.ts';
import { appSiteAssociation } from '../web/apple.ts';
import { notFoundPage } from '../web/not-found.tsx';
import { frontOf } from '../front.ts';
import { createQuiz } from '../quiz/quiz.tsx';
import { Census } from '../census.ts';
import { SITE_SIGNIN_OPEN, createAccount, onAccountPath, signInHeader } from '../web/account.tsx';
import { createSite } from '../web/site.tsx';
import { mergedSlugs } from '../web/permalinks.ts';
import {
  addWay,
  solveSign,
  blockPlayer,
  deleteSign,
  leaveSign,
  postSign,
  reportDuplicate,
  reportPlayer,
  reportSign,
  unblockPlayer,
  uploadPhoto
} from '../posting/posting.ts';
import { openApi } from './openapi.ts';
import {
  byNewest,
  catalogBadgeView,
  earnedBadgeView,
  meView,
  pinView,
  playerStats,
  playerView,
  signDetail,
  wayView,
  isPublic,
  heartPath,
  signSummary,
  visibleTo,
  type HeartView,
  type People,
  type Urls
} from './views.ts';

export type ApiOptions = {
  store: Store;
  urls: Urls;
  mailer: Mailer;
  photos: PhotoStore;
  moderator: Moderator;
  /** The address a request came from, for rate limits. */
  clientIp?: (c: Context) => string;
  /** The Apple Team ID that signs the iPhone app; without it there is no apple-app-site-association. */
  appleTeamId?: string;
  /** Hearts' counts and the app's views; without it hearts are off (counts null) and views dropped. */
  tinylytics?: Tinylytics;
  /** The players' newsletter: a new player joins it, a deleted one leaves; without it neither happens. */
  newsletter?: Newsletter;
  /** Every sign's heart count, read once a minute: one cache the API and the site share. */
  heartCounts?: HeartCounts;
  /** Where players' feedback is emailed; without it `POST /feedback` answers 503. */
  feedbackTo?: string;
  /** Cleared after a request that changed a page (src/edge-cache.ts); without it nothing is. */
  edgeCache?: EdgeCache;
  /** Opens Quiz whatever `QUIZ_OPEN` says: tests and `npm run dev`'s Quiz port. */
  quizOpen?: boolean;
  /**
   * Opens the site's signed-in side whatever `SITE_SIGNIN_OPEN` says (src/web/account.tsx): tests,
   * and `SITE_SIGNIN_OPEN=1 npm run dev`.
   */
  siteSignInOpen?: boolean;
  /** Logs the hourly census (src/census.ts): the live server only. */
  census?: boolean;
  /**
   * The least time, in milliseconds, between a sign-in form being drawn and its POST
   * (src/quiz/pause.ts): the live server and `npm run dev` give `SIGN_IN_PAUSE`. Without it a
   * form is taken however soon it comes, as tests post them.
   */
  signInPause?: number;
  /**
   * Cloudflare Turnstile on the website's and Quiz's sign-in form (src/auth/turnstile.ts): the live
   * server's, in the stack's mode. Without it no widget is drawn and nothing is checked or logged,
   * as tests and `npm run dev` have it.
   */
  turnstile?: TurnstileConfig;
};

/**
 * The app's build from its User-Agent, when it is the system's own (`RoadSignMath/95 CFNetwork/…
 * Darwin/…`: the first part is the app's name and its build number), else nothing.
 */
export function appBuild(userAgent: string | undefined): string | undefined {
  const match = /^[^\s/]{1,80}\/([0-9][0-9.]{0,39}) CFNetwork\//.exec(userAgent ?? '');
  return match?.[1];
}

/** The body of `POST /app/views`: its paths, checked. */
function appViews(body: Record<string, unknown>): string[] {
  const extra = Object.keys(body).filter((k) => k !== 'views');
  if (extra.length) fail('bad_request', `Only views can be sent, not ${extra.join(', ')}`);
  const views = body.views;
  if (!Array.isArray(views) || views.length < 1 || views.length > LIMITS.viewsMax) {
    return fail('bad_request', `views is a list of 1 to ${LIMITS.viewsMax}`);
  }
  return views.map((v: unknown, i) => {
    const view = v as Record<string, unknown> | null;
    if (!view || typeof view !== 'object' || Array.isArray(view) || Object.keys(view).some((k) => k !== 'path')) {
      return fail('bad_request', `views[${i}] is an object with only a path`);
    }
    const path = view.path;
    if (typeof path !== 'string' || path.length > LIMITS.viewPathMax || !VIEW_PATH.test(path)) {
      return fail('bad_request', `views[${i}].path must look like /signs/<slug> or /map`);
    }
    return path;
  });
}

/** Behind CloudFront the viewer's address arrives as `CloudFront-Viewer-Address: <ip>:<port>`. */
export function cloudFrontIp(c: Context): string {
  const raw = c.req.header('cloudfront-viewer-address');
  return raw ? raw.slice(0, raw.lastIndexOf(':')).replace(/^\[|\]$/g, '') : 'unknown';
}

function numberParam(c: Context, name: string, min: number, max: number): number {
  const raw = c.req.query(name);
  if (raw === undefined || raw.trim() === '') return fail('bad_request', `${name} is required`);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    return fail('bad_request', `${name} must be a number from ${min} to ${max}`);
  }
  return value;
}

const pathParam = (c: Context, name: string): string => c.req.param(name) ?? fail('not_found', 'No such route');

function limitParam(c: Context): number {
  const raw = c.req.query('limit');
  if (raw === undefined) return LIMITS.pageDefault;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > LIMITS.pageMax) {
    return fail('bad_request', `limit must be a whole number from 1 to ${LIMITS.pageMax}`);
  }
  return value;
}

const encodeCursor = (sign: Sign): string =>
  Buffer.from(JSON.stringify([sign.postedAt, sign.id])).toString('base64url');

function decodeCursor(raw: string): [string, string] {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string')) {
      return value as [string, string];
    }
  } catch {
    // falls through to the error below
  }
  return fail('bad_request', 'cursor is not one this API gave out');
}

type Data = { signs: Sign[]; people: People; blocked: Set<string> };
type Handler = (
  c: Context,
  ctx: { data: () => Promise<Data>; hearts: () => Promise<HeartView>; viewer?: Viewer }
) => Promise<Response>;

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body = (await c.req.json().catch(() => undefined)) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return fail('bad_request', 'The body must be a JSON object');
  return body as Record<string, unknown>;
}

export function createApi(options: ApiOptions): Hono {
  const { store, urls, mailer, clientIp = cloudFrontIp } = options;
  const { tinylytics } = options;
  const deps = { store, photos: options.photos, moderator: options.moderator, tinylytics };
  const heartDeps = { store, tinylytics, counts: options.heartCounts ?? new HeartCounts(tinylytics) };
  // Reports go where feedback goes.
  const reportMail = { store, mailer, urls, to: options.feedbackTo };
  const api = new Hono();

  /** The signs this reader sees, newest first, and every player by id. Read whole: there are few. */
  async function load(viewer: Pick<Viewer, 'player'> | undefined): Promise<Data> {
    const [signs, players, blocks] = await Promise.all([
      store.allSigns(),
      store.allPlayers(),
      viewer ? store.listBlocks(viewer.player.id) : []
    ]);
    const blocked = new Set(blocks.map((b) => b.blockedId));
    return {
      signs: signs.filter(visibleTo(viewer?.player.id, blocked)).sort(byNewest),
      people: new Map(players.map((p) => [p.id, p])),
      blocked
    };
  }

  /**
   * Every way on every shown sign this reader sees. Badges leave out the ways of players they
   * blocked, but still need them to know whether a sign was posted solved.
   */
  async function waysOn({ signs }: Data): Promise<Map<string, Way[]>> {
    const shown = signs.filter(isPublic);
    const lists = await Promise.all(shown.map((s) => store.listWays(s.id)));
    return new Map(shown.map((s, i) => [s.id, lists[i]]));
  }

  /** The player's badges, as this reader sees the signs and ways. */
  const badgesOf = async (playerId: string, data: Data): Promise<Earned[]> =>
    earnedBadges(playerId, data.signs, await waysOn(data), data.blocked);

  /** You, with your badges. */
  const me = async (player: Viewer['player'], data: Data) => ({
    ...meView(urls, player, data.signs),
    badges: (await badgesOf(player.id, data)).map((e) => earnedBadgeView(urls, e))
  });

  /**
   * What a post or a way just earned: the badges with the sign as it was written, less those
   * without it (or `before`). The sign and its ways come from the write itself, since a read
   * straight after it may not see them yet.
   */
  async function unlockedBy(playerId: string, data: Data, written: { sign: Sign; ways: Way[] }, before?: Earned[]) {
    const others = data.signs.filter((s) => s.id !== written.sign.id);
    const ways = await waysOn({ ...data, signs: others });
    const had = before ?? earnedBadges(playerId, others, ways, data.blocked);
    ways.set(written.sign.id, written.ways);
    const now = earnedBadges(playerId, [written.sign, ...others], ways, data.blocked);
    return newlyEarned(had, now).map((e) => earnedBadgeView(urls, e));
  }

  /** A sign this reader can see, by id (in any case, as the site's pages take it) or slug. */
  const findSign = (signs: Sign[], key: string): Sign =>
    signs.find((s) => s.id === key.toUpperCase() || s.slug === key) ?? fail('not_found', 'No sign by that id');

  /** A sign and the ways this reader sees, each with who else found it. */
  const detail = async (people: People, blocked: Set<string>, sign: Sign, ways: Way[], hearts: HeartView) =>
    signDetail(
      urls,
      people,
      sign,
      ways.filter((w) => !blocked.has(w.playerId)),
      hearts,
      await store.listCoFinds(sign.id),
      blocked
    );

  /**
   * How a list draws each sign for this reader. For one who blocked someone, the ways are read, so
   * a sign's first way and its count are the ones they see, as on its page.
   */
  async function summaries(signs: Sign[], { people, blocked }: Data, hearts: HeartView) {
    const seen = blocked.size
      ? await Promise.all(
          signs.map(async (s) =>
            s.wayCount ? (await store.listWays(s.id)).filter((w) => !blocked.has(w.playerId)) : undefined
          )
        )
      : [];
    return signs.map((s, i) => signSummary(urls, people, s, seen[i], hearts));
  }

  const handlers: Record<string, Handler> = {
    async getIndex(c, { data }) {
      const { signs, people } = await data();
      const finders = new Set(signs.flatMap((s) => s.finders.map((f) => f.playerId)).filter(Boolean));
      const states = new Set(signs.map((s) => s.place.state).filter(Boolean));
      return c.json({
        api_version: API_VERSION,
        signs: signs.length,
        players: [...people.keys()].filter((id) => finders.has(id)).length,
        states: states.size,
        openapi_url: `${urls.site}/api/v1/openapi.json`
      });
    },

    async getOpenApi(c) {
      return c.json(openApi());
    },

    async listSigns(c, { data, hearts }) {
      const [loaded, h] = await Promise.all([data(), hearts()]);
      const { signs } = loaded;
      const limit = limitParam(c);
      const raw = c.req.query('cursor');
      let start = 0;
      if (raw) {
        const [postedAt, id] = decodeCursor(raw);
        start = signs.findIndex((s) => byNewest(s, { postedAt, id } as Sign) > 0);
        if (start < 0) start = signs.length;
      }
      const page = signs.slice(start, start + limit);
      const more = start + limit < signs.length;
      return c.json({
        signs: await summaries(page, loaded, h),
        next_cursor: more ? encodeCursor(page[page.length - 1]) : null
      });
    },

    async listSignsNear(c, { data, hearts }) {
      const [loaded, h] = await Promise.all([data(), hearts()]);
      const { signs } = loaded;
      const lat = numberParam(c, 'lat', -90, 90);
      const lng = numberParam(c, 'lng', -180, 180);
      const near = signs
        .filter((s) => s.place.lat !== undefined && s.place.lng !== undefined)
        .map((s) => ({ sign: s, miles: miles(lat, lng, s.place.lat!, s.place.lng!) }))
        .sort((a, b) => a.miles - b.miles)
        .slice(0, LIMITS.nearMax);
      const drawn = await summaries(
        near.map((n) => n.sign),
        loaded,
        h
      );
      return c.json({
        signs: drawn.map((s, i) => ({ ...s, miles: Math.round(near[i].miles * 10) / 10 }))
      });
    },

    async listSignsPopular(c, { data, hearts }) {
      const [loaded, h] = await Promise.all([data(), hearts()]);
      const { signs } = loaded;
      // The signs come newest first, and the sort is stable, so ties (and the unhearted, at 0)
      // stay newest first. Without counts it is the newest.
      const count = (s: Sign) => h.counts?.get(heartPath(s)) ?? 0;
      const popular = [...signs].sort((a, b) => count(b) - count(a)).slice(0, LIMITS.popularMax);
      return c.json({ signs: await summaries(popular, loaded, h) });
    },

    async listSignsComplex(c, { data, hearts }) {
      const [{ signs, people, blocked }, h] = await Promise.all([data(), hearts()]);
      // A sign's complexity is its most complex way this reader sees: a blocked player's ways
      // drop out, as everywhere else. The signs come newest first and the sort is stable, so
      // ties stay newest first and the unsolved, at 0, come last.
      const lists = await Promise.all(signs.map((s) => store.listWays(s.id)));
      const scored = signs
        .map((s, i) => ({ sign: s, ways: lists[i].filter((w) => !blocked.has(w.playerId)) }))
        .map((x) => ({ ...x, complexity: signComplexity(x.ways) }))
        .sort((a, b) => b.complexity - a.complexity)
        .slice(0, LIMITS.complexMax);
      return c.json({
        signs: scored.map((x) => ({ ...signSummary(urls, people, x.sign, x.ways, h), complexity: x.complexity }))
      });
    },

    async listSimilarSigns(c, { data, hearts }) {
      const [loaded, h] = await Promise.all([data(), hearts()]);
      const lat = numberParam(c, 'lat', -90, 90);
      const lng = numberParam(c, 'lng', -180, 180);
      const raw = (c.req.query('numbers') ?? '')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      if (raw.length === 0) fail('bad_request', 'numbers is required');
      if (raw.length > LIMITS.similarNumbersMax) {
        fail('bad_request', `numbers may hold at most ${LIMITS.similarNumbersMax}`);
      }
      if (!raw.every((n) => /^\d*\.?\d+$|^\d+\.$/.test(n))) fail('bad_request', 'numbers must be plain numbers');
      const wanted = raw.map(normalizeNumber);
      const similar = similarSigns(loaded.signs, lat, lng, wanted);
      const drawn = await summaries(
        similar.map((n) => n.sign),
        loaded,
        h
      );
      return c.json({
        signs: drawn.map((s, i) => ({ ...s, miles: Math.round(similar[i].miles * 10) / 10 }))
      });
    },

    async getSign(c, { data, hearts }) {
      const [{ signs, people, blocked }, h] = await Promise.all([data(), hearts()]);
      const sign = findSign(signs, pathParam(c, 'id'));
      return c.json(await detail(people, blocked, sign, await store.listWays(sign.id), h));
    },

    async getMap(c, { data, hearts }) {
      const [{ signs, people }, h] = await Promise.all([data(), hearts()]);
      const years = [...new Set(signs.map((s) => Number(s.foundOn.slice(0, 4))))].sort((a, b) => a - b);
      return c.json({ pins: signs.map((s) => pinView(urls, people, s, h)), years });
    },

    async listPlayers(c, { data }) {
      const { signs, people } = await data();
      const playing = [...people.values()]
        .map((player) => ({ player, latest: playerStats(player, signs).signs[0] }))
        .filter((p) => p.latest)
        .sort((a, b) => byNewest(a.latest, b.latest));
      return c.json({ players: playing.map((p) => playerView(urls, p.player, signs)) });
    },

    async getPlayer(c, { data, hearts }) {
      const [loaded, h] = await Promise.all([data(), hearts()]);
      const { signs, people } = loaded;
      // A handle, or the player's id: their page's address on the site (/players/<id>), which the
      // App Store app passes here as it is when it opens a link to that page, in any case.
      const key = pathParam(c, 'handle');
      const player =
        [...people.values()].find((p) => p.handle === key) ??
        people.get(key.toUpperCase()) ??
        fail('not_found', 'No player by that handle');
      const stats = playerStats(player, signs);
      const badges = await badgesOf(player.id, loaded);
      return c.json({
        ...playerView(urls, player, signs),
        signs: await summaries(stats.signs, loaded, h),
        badges: badges.map((e) => earnedBadgeView(urls, e))
      });
    },

    async getBadges(c) {
      return c.json({ badges: catalog().map(catalogBadgeView) });
    },

    async startSignIn(c) {
      const body = await jsonBody(c);
      const link = (loginId: string, token: string) =>
        `${urls.site}/signin?l=${encodeURIComponent(loginId)}&t=${encodeURIComponent(token)}`;
      const started = await startSignIn({ store, mailer, link }, body.email, clientIp(c));
      return c.json({ login_id: started.loginId, expires_in: started.expiresIn }, 202);
    },

    async finishSignIn(c) {
      const body = await jsonBody(c);
      const done = await finishSignIn(
        store,
        { loginId: body.login_id, code: body.code, token: body.token },
        'app',
        clientIp(c)
      );
      // A new player joins the newsletter (Jamie, 2026-11-07), tagged `app`. Never in the way.
      await newsletterAtSignIn({ store, newsletter: options.newsletter }, done, 'app');
      // Read as the player just signed in, not the anonymous request: their blocks and held signs.
      const signedIn = await load({ player: done.player });
      return c.json({ token: done.token, new_player: done.isNew, me: await me(done.player, signedIn) });
    },

    async signOut(c, { viewer }) {
      await signOut(store, viewer!);
      return c.body(null, 204);
    },

    async getMe(c, { data, viewer }) {
      return c.json(await me(viewer!.player, await data()));
    },

    async updateMe(c, { data, viewer }) {
      const player = await updateMe(deps, viewer!.player, await jsonBody(c));
      return c.json(await me(player, await data()));
    },

    async deleteMe(c, { viewer }) {
      // They leave the newsletter too. A failure is logged and doesn't undo the delete.
      await removePlayer({ ...deps, newsletter: options.newsletter }, viewer!.player);
      return c.body(null, 204);
    },

    async setAvatar(c, { data, viewer }) {
      const length = c.req.header('content-length');
      const player = await setAvatar(
        deps,
        viewer!.player,
        c.req.header('content-type'),
        () => bodyUpTo(c.req.raw, LIMITS.photoBytes),
        length === undefined ? undefined : Number(length)
      );
      return c.json(await me(player, await data()));
    },

    async removeAvatar(c, { data, viewer }) {
      return c.json(await me(await removeAvatar(deps, viewer!.player), await data()));
    },

    async listBlocks(c, { data, viewer }) {
      const { people } = await data();
      const blocks = await store.listBlocks(viewer!.player.id);
      const players = blocks.map((b) => people.get(b.blockedId)).filter((p) => p !== undefined);
      return c.json({ players: players.map((p) => ({ handle: p.handle, name: p.name })) });
    },

    async getMyActivity(c, { viewer }) {
      return c.json(await myActivity(store, urls, viewer!.player, nowSeconds()));
    },

    async getMyPhoto(c, { viewer }) {
      const photoId = pathParam(c, 'photoId');
      const size = pathParam(c, 'size');
      if (size !== 'large' && size !== 'thumb') return fail('bad_request', 'size is large or thumb');
      const none = () => fail('not_found', 'No photo of yours by that id');
      const mine =
        (await store.allSigns()).find(
          (s) => s.postedBy === viewer!.player.id && s.photos.some((p) => p.id === photoId)
        ) ?? none();
      const bytes = (await options.photos.get(photoId, size, isPublic(mine) ? 'shown' : 'held')) ?? none();
      return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'image/jpeg' });
    },

    async uploadPhoto(c, { viewer }) {
      const length = c.req.header('content-length');
      const upload = await uploadPhoto(
        deps,
        viewer!.player,
        c.req.header('content-type'),
        () => bodyUpTo(c.req.raw, LIMITS.photoBytes),
        length === undefined ? undefined : Number(length)
      );
      return c.json(upload, 201);
    },

    async postSign(c, { hearts, viewer }) {
      const body = await jsonBody(c);
      const poster = viewer!.player;
      const { sign, ways } = await postSign(deps, poster, body, c.req.header('idempotency-key'));
      // Read after the post, so what it unlocked is measured against everything but this sign: a
      // replay tells the same news.
      const after = await load(viewer);
      // A replayed post can carry ways added since, by players the poster has blocked.
      const answer = await detail(after.people, after.blocked, sign, ways, await hearts());
      return c.json({ ...answer, unlocked: await unlockedBy(poster.id, after, { sign, ways }) }, 201);
    },

    async deleteSign(c, { data, viewer }) {
      const sign = findSign((await data()).signs, pathParam(c, 'id'));
      await deleteSign(deps, viewer!.player, sign);
      return c.body(null, 204);
    },

    async leaveSign(c, { data, viewer }) {
      const player = viewer!.player;
      const key = pathParam(c, 'id');
      // A sign that credits them, even one they can't see (hidden, or posted by a player they
      // blocked); any other they see answers as one that doesn't credit them.
      const credited = (await store.allSigns()).filter((s) => s.finders.some((f) => f.playerId === player.id));
      const sign =
        credited.find((s) => s.id === key.toUpperCase() || s.slug === key) ?? findSign((await data()).signs, key);
      await leaveSign(store, player, sign);
      return c.body(null, 204);
    },

    async addWay(c, { data, hearts, viewer }) {
      const loaded = await data();
      const { signs, people, blocked } = loaded;
      const sign = findSign(signs, pathParam(c, 'id'));
      const before = await badgesOf(viewer!.player.id, loaded);
      const ways = await addWay(deps, viewer!.player, sign, await jsonBody(c));
      const fresh = (await store.getSign(sign.id)) ?? sign;
      const answer = await detail(people, blocked, fresh, ways, await hearts());
      const unlocked = await unlockedBy(viewer!.player.id, loaded, { sign: fresh, ways }, before);
      return c.json({ ...answer, unlocked }, 201);
    },

    async solveSign(c, { data, hearts, viewer }) {
      const loaded = await data();
      const { signs, people, blocked } = loaded;
      const sign = findSign(signs, pathParam(c, 'id'));
      const before = await badgesOf(viewer!.player.id, loaded);
      // Through the API it is the app; Quiz's own pages will say 'quiz'.
      const solved = await solveSign(deps, viewer!.player, sign, await jsonBody(c), 'app');
      const fresh = (await store.getSign(sign.id)) ?? sign;
      const answer = await detail(people, blocked, fresh, solved.ways, await hearts());
      // Finding a way already there credits you on it and earns no badge.
      const unlocked =
        solved.result === 'new_way'
          ? await unlockedBy(viewer!.player.id, loaded, { sign: fresh, ways: solved.ways }, before)
          : [];
      // The way it found, as the reader sees the sign: a blocked player's way keeps its math, not its name.
      const way = answer.ways.find((w) => w.id === solved.way.id) ?? {
        ...wayView(people, solved.way, await store.listCoFinds(sign.id), blocked),
        by: null
      };
      return c.json({ result: solved.result, way, ...answer, unlocked });
    },

    async heartSign(c, { data, viewer }) {
      const sign = findSign((await data()).signs, pathParam(c, 'id'));
      return c.json(await setHeart(heartDeps, viewer!.player, sign, true));
    },

    async unheartSign(c, { data, viewer }) {
      const key = pathParam(c, 'id');
      // A heart given before the sign was hidden, or its poster blocked, can still be taken back.
      const mine = await store.listHearts(viewer!.player.id);
      const sign =
        (await store.allSigns()).find(
          (s) => (s.id === key.toUpperCase() || s.slug === key) && mine.some((h) => h.signId === s.id)
        ) ?? findSign((await data()).signs, key);
      return c.json(await setHeart(heartDeps, viewer!.player, sign, false));
    },

    async countAppViews(c) {
      const paths = appViews(await jsonBody(c));
      const now = nowSeconds();
      const later = 'Too many views for now. Try again in an hour.';
      await limit(store, `views:${network(clientIp(c))}`, LIMITS.viewBatchesAnHour, 3600, now, later);
      await limit(store, 'views-all', LIMITS.viewBatchesAllAnHour, 3600, now, later);
      if (tinylytics) {
        const appVersion = appBuild(c.req.header('user-agent'));
        // Awaited, briefly: work after the answer may never run on the platform.
        await tinylytics.countScreens({ paths, ...(appVersion ? { appVersion } : {}) }).catch((err: unknown) => {
          if (!(err instanceof TinylyticsUnavailable)) throw err;
          if (!err.off)
            console.error({ event: 'tinylytics', op: 'views', outcome: 'unavailable', detail: err.message });
        });
      }
      return c.json({ accepted: paths.length }, 202);
    },

    async reportSign(c, { data, viewer }) {
      const sign = findSign((await data()).signs, pathParam(c, 'id'));
      const reporter = viewer!.player;
      // Jamie gets an email of each new report (src/reports.ts), best-effort.
      const report = await reportSign(deps, reporter, sign, await jsonBody(c), (saved, fresh) =>
        mailReport(reportMail, reporter, fresh, saved)
      );
      return c.json({ outcome: report.outcome, note: report.note });
    },

    async reportDuplicate(c, { data, viewer }) {
      const { signs } = await data();
      const sign = findSign(signs, pathParam(c, 'id'));
      const body = await jsonBody(c);
      const sameAs = body.same_as;
      if (typeof sameAs !== 'string' || !sameAs) return fail('bad_request', 'same_as must be a sign’s id or slug');
      const other = findSign(signs, sameAs);
      const report = await reportDuplicate(store, viewer!.player, sign, other, body, 'app', (kept) =>
        mailDuplicate(reportMail, viewer!.player, sign, other, kept)
      );
      return c.json({ same_as: other.slug, note: report.note ?? null });
    },

    async blockPlayer(c, { viewer }) {
      await blockPlayer(store, viewer!.player, pathParam(c, 'handle'));
      return c.body(null, 204);
    },

    async reportPlayer(c, { viewer }) {
      const reporter = viewer!.player;
      // Jamie gets an email of each new report (src/reports.ts), best-effort; nothing is hidden.
      await reportPlayer(store, reporter, pathParam(c, 'handle'), await jsonBody(c), (saved, reported) =>
        mailPlayerReport(reportMail, reporter, reported, saved)
      );
      return c.json({ received: true });
    },

    async unblockPlayer(c, { viewer }) {
      await unblockPlayer(store, viewer!.player, pathParam(c, 'handle'));
      return c.body(null, 204);
    },

    async sendFeedback(c, { data, viewer }) {
      const body = await jsonBody(c);
      const player = viewer!.player;
      const { sign_count } = playerStats(player, (await data()).signs);
      await sendFeedback({ store, mailer, urls, to: options.feedbackTo }, player, sign_count, body, nowSeconds());
      return c.json({ sent: true }, 202);
    }
  };

  api.use('*', async (c, next) => {
    await next();
    c.header('API-Version', API_VERSION);
    // The edge keys public reads on Authorization; this tells every cache after it the same.
    c.header('Vary', 'Authorization', { append: true });
    const personal = c.req.header('authorization') !== undefined;
    if (c.req.method === 'GET' && c.res.status === 200 && !personal) c.header('Cache-Control', 'public, max-age=60');
    else c.header('Cache-Control', 'no-store');
  });

  for (const route of ROUTES) {
    const handler = handlers[route.operationId];
    if (!handler) throw new Error(`No handler for ${route.operationId}`);
    const path = route.path.replace(/\{(\w+)\}/g, ':$1') || '/';
    api.on(route.method.toUpperCase(), path, async (c) => {
      const viewer = await viewerFor(store, c.req.header('authorization'));
      if (route.auth === 'signed_in' && !viewer) fail('unauthorized', 'Sign in first');
      let loaded: Promise<Data> | undefined;
      let hearts: Promise<HeartView> | undefined;
      return handler(c, {
        data: () => (loaded ??= load(viewer)),
        hearts: () => (hearts ??= heartView(heartDeps, viewer?.player.id)),
        viewer
      });
    });
  }

  api.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: { code: err.code, message: err.message } }, STATUS[err.code]);
    console.error(err);
    return c.json({ error: { code: 'internal', message: 'Something broke on the server' } }, 500);
  });

  return api;
}

/** The whole server: the site's front and, through Quiz's distribution, Quiz (src/front.ts). */
export function createApp(given: ApiOptions): Hono {
  const changes = given.edgeCache ? new PageChanges(given.edgeCache) : undefined;
  const options = {
    ...given,
    store: changes ? changes.watch(given.store) : given.store,
    heartCounts: given.heartCounts ?? new HeartCounts(given.tinylytics)
  };
  const app = new Hono();
  if (given.census) app.use('*', new Census(given.store).middleware());
  // A page write through either front clears the site's cache, so the middleware is outside both.
  if (changes) app.use('*', changes.middleware());
  // A merged sign's old slug leads to the sign it went into, on both fronts and in the API.
  app.use('*', mergedSlugs(options.store));
  const site = siteApp(options);
  const quiz = createQuiz({ ...options, clientIp: options.clientIp ?? cloudFrontIp });
  app.all('*', (c) => (frontOf(c) === 'quiz' ? quiz : site).fetch(c.req.raw, c.env));
  return app;
}

/** The site's front: the API under /api/v1 and the website's pages beside it. */
function siteApp(options: ApiOptions & { heartCounts: HeartCounts }): Hono {
  const app = new Hono();
  app.route('/api/v1', createApi(options));
  if (options.appleTeamId) {
    const association = JSON.stringify(appSiteAssociation(options.appleTeamId));
    const serve = (c: Context) =>
      c.body(association, 200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' });
    app.get('/.well-known/apple-app-site-association', serve);
    app.get('/apple-app-site-association', serve);
  }
  // The website's signed-in side, only while it is open (src/web/account.tsx): shut, the site is as it was.
  if (options.siteSignInOpen ?? SITE_SIGNIN_OPEN) {
    app.use('*', signInHeader());
    app.route('/', createAccount({ ...options, clientIp: options.clientIp ?? cloudFrontIp }));
  }
  app.route('/', createSite(options));
  const signInOpen = options.siteSignInOpen ?? SITE_SIGNIN_OPEN;
  const page = notFoundPage({ ...options, uncounted: (path) => signInOpen && onAccountPath(path) });
  app.notFound((c) => {
    if (!c.req.path.startsWith('/api/')) return page(c);
    c.header('API-Version', API_VERSION);
    c.header('Cache-Control', 'no-store');
    return c.json({ error: { code: 'not_found', message: 'No such route' } }, 404);
  });
  return app;
}
