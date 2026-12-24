// What the API sends: snake_case JSON built from the stored records. A player's email never
// leaves the server, and only shown signs are public.

import { badge, type Badge, type Earned } from '../domain/badges.ts';
import { texOf } from '../domain/equation.ts';
import type { CoFind, Finder, Player, Sign, Way } from '../domain/types.ts';

export type Urls = {
  /** The site's origin, "https://roadsignmath.xyz". */
  site: string;
  /** Quiz's origin, "https://quiz.roadsignmath.xyz"; without it, the site's with `quiz.` in front. */
  quiz?: string;
};

// Pages are addressed by name: a sign by its slug, a player by their handle, neither of which
// ever changes (src/web/permalinks.ts; an id goes on to these with a 301).

/** A sign's page on the site: `/signs/<slug>`. */
export const signPath = (sign: Pick<Sign, 'slug'>): string => `/signs/${sign.slug}`;
export const signUrl = (urls: Urls, sign: Pick<Sign, 'slug'>): string => `${urls.site}${signPath(sign)}`;
/** A player's page on the site: `/players/<handle>`. Their feeds are beside it. */
export const playerPath = (player: Pick<Player, 'handle'>): string => `/players/${player.handle}`;
export const playerUrl = (urls: Urls, player: Pick<Player, 'handle'>): string => `${urls.site}${playerPath(player)}`;

/**
 * Where a sign's hearts are counted on Tinylytics: its address by slug, the path the site's kudos
 * buttons and the app's hearts have always used. Never change it, or every heart count starts
 * again at none.
 */
export const heartPath = (sign: Pick<Sign, 'slug'>): string => `/signs/${sign.slug}`;

/**
 * A sign's id in the feeds: its address by slug, as every item has carried it from the start.
 * Never change it, or micro.blog imports every sign again and cross-posts each one once more.
 */
export const feedItemId = (urls: Urls, sign: Pick<Sign, 'slug'>): string => `${urls.site}/signs/${sign.slug}`;

export const photoUrl = (urls: Urls, photoId: string, size: 'large' | 'thumb'): string =>
  `${urls.site}/p/${photoId}/${size}.jpg`;
/** A held or hidden sign's photo, which only its poster can fetch, with their token. */
export const heldPhotoUrl = (urls: Urls, photoId: string, size: 'large' | 'thumb'): string =>
  `${urls.site}/api/v1/me/photos/${photoId}/${size}`;

export const isPublic = (sign: Sign): boolean => sign.visibility === 'shown';

/** What one reader sees: shown signs and their own, less the posts of players they blocked. */
export const visibleTo =
  (viewerId: string | undefined, blocked: Set<string>) =>
  (sign: Sign): boolean =>
    (isPublic(sign) || sign.postedBy === viewerId) && !blocked.has(sign.postedBy);

/** Newest first; postedAt ties go to the larger id. */
export const byNewest = (a: Sign, b: Sign): number => b.postedAt.localeCompare(a.postedAt) || b.id.localeCompare(a.id);

export type People = Map<string, Player>;

/**
 * A finder's name as it is now: a player's own, so a new name shows on every sign they're on, or
 * the name typed for someone who doesn't play. The name kept on the sign stands in for a player
 * who isn't there to read.
 */
export const finderName = (people: People, f: Finder): string =>
  (f.playerId !== undefined && people.get(f.playerId)?.name) || f.name;

/** The sign with its finders under the names they have now. */
export const withFinderNames = (people: People, sign: Sign): Sign => ({
  ...sign,
  finders: sign.finders.map((f) => ({ ...f, name: finderName(people, f) }))
});

/**
 * Hearts as one reader sees them: every sign's count by path (missing when the counts can't be
 * read) and, signed in, the ids of the signs they hearted.
 */
export type HeartView = { counts?: Map<string, number>; mine?: Set<string> };

const heartsOf = (hearts: HeartView, sign: Sign) => ({
  hearts: hearts.counts ? (hearts.counts.get(heartPath(sign)) ?? 0) : null,
  hearted: hearts.mine ? hearts.mine.has(sign.id) : null
});

function handleOf(people: People, playerId: string | undefined): string | null {
  return (playerId && people.get(playerId)?.handle) || null;
}

/** A sign as the feed, the map sheet and a player's grid show it, to a reader who blocked `blocked`. */
export function signSummary(
  urls: Urls,
  people: People,
  sign: Sign,
  blocked: ReadonlySet<string> = new Set(),
  hearts: HeartView = {}
) {
  const url = isPublic(sign) ? photoUrl : heldPhotoUrl;
  const first = sign.firstWay && !blocked.has(sign.firstWay.playerId) ? sign.firstWay : undefined;
  return {
    id: sign.id,
    slug: sign.slug,
    title: sign.title,
    url: signUrl(urls, sign),
    caption: sign.caption ?? null,
    found_on: sign.foundOn,
    posted_at: sign.postedAt,
    posted_by: handleOf(people, sign.postedBy),
    place: {
      label: sign.place.label,
      state: sign.place.state ?? null,
      lat: sign.place.lat ?? null,
      lng: sign.place.lng ?? null,
      approximate: sign.place.approximate
    },
    photos: sign.photos.map((p) => ({
      id: p.id,
      width: p.width,
      height: p.height,
      alt: p.alt,
      url: url(urls, p.id, 'large'),
      thumb_url: url(urls, p.id, 'thumb')
    })),
    numbers: sign.numbers.map((n) => ({
      value: n.value,
      text: n.text ?? null,
      why: n.why ?? null,
      box: n.box ?? null
    })),
    finders: sign.finders.map((f) => ({
      name: finderName(people, f),
      handle: handleOf(people, f.playerId),
      role: f.role
    })),
    first_way: first ? { text: first.text, tex: texOf(first.text) ?? null, value: first.value } : null,
    way_count: sign.wayCount,
    ...heartsOf(hearts, sign),
    visibility: sign.visibility,
    moderation_note: sign.visibility === 'shown' ? null : (sign.moderation?.note ?? null)
  };
}

/**
 * A way, with who else found it (`coFinds`, the sign's, oldest first) less the players in
 * `blocked` and any without a name.
 */
export function wayView(people: People, way: Way, coFinds: CoFind[] = [], blocked: ReadonlySet<string> = new Set()) {
  const player = people.get(way.playerId);
  const also = coFinds
    .filter((c) => c.wayId === way.id && !blocked.has(c.playerId))
    .map((c) => people.get(c.playerId))
    .filter((p): p is Player => !!p?.name);
  return {
    id: way.id,
    text: way.text,
    tex: texOf(way.text) ?? null,
    value: way.value,
    numbers: way.numbers,
    by: player ? { handle: player.handle, name: player.name } : null,
    created_at: way.createdAt,
    also_found_by: also.map((p) => ({ handle: p.handle, name: p.name }))
  };
}

/**
 * One sign's page: the summary and the ways this reader sees, oldest first, each with who also
 * found it (less the players in `blocked`).
 */
export function signDetail(
  urls: Urls,
  people: People,
  sign: Sign,
  ways: Way[],
  hearts: HeartView = {},
  coFinds: CoFind[] = [],
  blocked: ReadonlySet<string> = new Set()
) {
  const first = ways[0];
  return {
    ...signSummary(urls, people, sign, undefined, hearts),
    first_way: first ? { text: first.text, tex: texOf(first.text) ?? null, value: first.value } : null,
    way_count: ways.length,
    ways: ways.map((w) => wayView(people, w, coFinds, blocked))
  };
}

/**
 * A pin on the map: enough to draw it, fill the sheet, and search every pin by town, state,
 * number or finder without reading each sign. The app reads every pin at once, so the numbers
 * are bare values and the finders bare names.
 */
export function pinView(urls: Urls, people: People, sign: Sign, hearts: HeartView = {}) {
  const photo = sign.photos[0];
  return {
    id: sign.id,
    slug: sign.slug,
    title: sign.title,
    url: signUrl(urls, sign),
    lat: sign.place.lat ?? null,
    lng: sign.place.lng ?? null,
    approximate: sign.place.approximate,
    state: sign.place.state ?? null,
    place_label: sign.place.label,
    found_on: sign.foundOn,
    numbers: sign.numbers.map((n) => n.value),
    finders: sign.finders.map((f) => ({ name: finderName(people, f), handle: handleOf(people, f.playerId) })),
    thumb_url: photo ? (isPublic(sign) ? photoUrl : heldPhotoUrl)(urls, photo.id, 'thumb') : null,
    ...heartsOf(hearts, sign)
  };
}

/** What a player's signs add up to. Signs count when the player found them. */
export function playerStats(player: Player, signs: Sign[]) {
  const theirs = signs.filter((s) => s.finders.some((f) => f.playerId === player.id));
  const states = [...new Set(theirs.map((s) => s.place.state).filter((s): s is string => !!s))].sort();
  const years = theirs.map((s) => Number(s.foundOn.slice(0, 4)));
  return {
    signs: theirs.sort(byNewest),
    sign_count: theirs.length,
    states,
    first_year: years.length ? Math.min(...years) : null
  };
}

/** A website as a page shows it: its host, without a leading www. */
export function websiteHost(website: string): string {
  try {
    return new URL(website).hostname.replace(/^www\./, '');
  } catch {
    return website;
  }
}

export function playerView(urls: Urls, player: Player, signs: Sign[]) {
  const stats = playerStats(player, signs);
  return {
    handle: player.handle,
    name: player.name,
    avatar_color: player.avatarColor,
    avatar_url: player.avatar ? photoUrl(urls, player.avatar, 'large') : null,
    avatar_thumb_url: player.avatar ? photoUrl(urls, player.avatar, 'thumb') : null,
    bio: player.bio ?? null,
    website: player.website ?? null,
    home: player.home ?? null,
    url: playerUrl(urls, player),
    sign_count: stats.sign_count,
    states: stats.states,
    first_year: stats.first_year
  };
}

/** You, as only you see yourself. */
export function meView(urls: Urls, player: Player, signs: Sign[]) {
  return { ...playerView(urls, player, signs), email: player.email ?? '', needs_name: !player.name };
}

/** A badge in the catalog. A secret one shows only its shelf until it is earned. */
export function catalogBadgeView(b: Badge) {
  return b.secret
    ? { id: b.id, shelf: b.shelf, secret: true, name: null, how: null, mark: null, steps: null }
    : { id: b.id, shelf: b.shelf, secret: false, name: b.name, how: b.how, mark: b.mark, steps: b.steps ?? null };
}

/** An earned badge: what it is, and the sign and day that earned it. A stepped badge shows its step. */
export function earnedBadgeView(urls: Urls, earned: Earned) {
  const b = badge(earned.id);
  return {
    id: b.id,
    shelf: b.shelf,
    name: b.name,
    how: b.how,
    mark: earned.step === undefined ? b.mark : String(earned.step),
    step: earned.step ?? null,
    earned_on: earned.on,
    sign: { id: earned.sign.id, slug: earned.sign.slug, title: earned.sign.title, url: signUrl(urls, earned.sign) }
  };
}
