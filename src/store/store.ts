import { createHash } from 'node:crypto';
import { orderOnlyKey, sameWayKey } from '../domain/equation.ts';
import type {
  CoFind,
  Block,
  DuplicateReport,
  PlayerReport,
  Heart,
  Login,
  Player,
  Report,
  Session,
  Sign,
  Upload,
  Way
} from '../domain/types.ts';

export type PlayerChanges = {
  name?: string;
  handle?: string;
  bio?: string | null;
  website?: string | null;
  home?: string | null;
};

/** The sign fields that change after posting; null removes one. */
export type SignChanges = {
  visibility?: Sign['visibility'];
  finders?: Sign['finders'];
  wayCount?: number;
  firstWay?: Sign['firstWay'] | null;
  moderation?: Sign['moderation'] | null;
  /** Replaces the whole place (the owner's `set-place`). */
  place?: Sign['place'];
  /** The owner's `merge-signs` and `set-alt`: the photos as a whole, in order. */
  photos?: Sign['photos'];
  caption?: string | null;
  foundOn?: string;
  postedAt?: string;
  merged?: Sign['merged'];
};

/**
 * Where signs, ways and players live. Two versions: MemoryStore (tests and `npm run dev`) and
 * DynamoStore (the live table). At this size every list is read whole and filtered in memory.
 */
export interface Store {
  /** Every sign, whatever its visibility. */
  allSigns(): Promise<Sign[]>;
  /** `consistent` reads it strongly consistent, to see a delete or write just made. */
  getSign(id: string, consistent?: boolean): Promise<Sign | undefined>;
  putSign(sign: Sign): Promise<void>;
  /**
   * Changes some of a sign's fields in place, so a new way can't undo a report's hide or the
   * other way round. False when the sign is gone.
   */
  updateSign(id: string, changes: SignChanges): Promise<boolean>;
  /** Reserves a slug for the sign; false when another sign has it. */
  claimSlug(slug: string, signId: string): Promise<boolean>;
  /** Frees the slug if this sign holds it, for a post that failed before its sign was written. */
  releaseSlug(slug: string, signId: string): Promise<void>;
  /**
   * The sign a slug's row points at, and, when the owner's `merge-signs` moved it there, the sign
   * it was first claimed for. Undefined when no row holds it.
   */
  slugHolder(slug: string): Promise<{ signId: string; movedFrom?: string } | undefined>;
  /**
   * Points a slug at another sign, for a merge: only while `fromId` holds it (or `toId` already
   * does). True when `toId` holds it after. Deleting `fromId` then leaves the row alone, so the
   * old address keeps leading to `toId` and no new sign is ever given the slug.
   */
  moveSlug(slug: string, fromId: string, toId: string): Promise<boolean>;
  /** Removes the sign, its ways, its reports (duplicate ones too) and its slug. */
  deleteSign(id: string): Promise<void>;
  /** Oldest first. */
  listWays(signId: string): Promise<Way[]>;
  /**
   * Reserves a way's math on its sign for the way, so two requests at once can't add the same
   * way twice; false when another way on the sign has it. `deleteWay` frees it.
   */
  claimWay(signId: string, text: string, wayId: string): Promise<boolean>;
  putWay(way: Way): Promise<void>;
  /** Removes the way and frees its math on the sign. */
  deleteWay(way: Way): Promise<void>;
  /**
   * Adds a way to a sign that has one already or none, in one all-or-nothing write: reserves its
   * math, stores it, counts it, and makes it the sign's first way when it has none. `taken` when
   * another way has its math, `reordered` when another way added through here is the same way in
   * another order (`sameWayKey`), `gone` when the sign was deleted; in each, nothing is written.
   */
  addWay(way: Way): Promise<'added' | 'taken' | 'reordered' | 'gone'>;
  /** Who also found the ways on a sign, oldest first. */
  listCoFinds(signId: string): Promise<CoFind[]>;
  /**
   * Credits a player with a way already on its sign, once, in one write that checks the way and
   * the player are still there: `already` when they have it, `gone` when the way or the player was
   * deleted.
   */
  addCoFind(coFind: CoFind, way: Way): Promise<'added' | 'already' | 'gone'>;
  deleteCoFind(coFind: CoFind): Promise<void>;
  allPlayers(): Promise<Player[]>;
  /** `consistent` reads it strongly consistent, to see a delete or write just made. */
  getPlayer(id: string, consistent?: boolean): Promise<Player | undefined>;
  /** Writes the player's row. The email and handle are claimed separately, first. */
  putPlayer(player: Player): Promise<void>;
  /**
   * Changes some of a player's fields in place; null removes a bio, website or home. With
   * `onlyIfUnnamed`, changes nothing unless the player still has no name. False when nothing
   * changed because the player is gone or already named.
   */
  updatePlayer(id: string, changes: PlayerChanges, onlyIfUnnamed?: boolean): Promise<boolean>;
  /** Replaces the player's confirmed newsletter tags; nothing happens if the player is gone. */
  setNewsletterTags(id: string, tags: string[]): Promise<void>;
  /**
   * Points the player at a new profile photo, or at none with null, and returns the photo it
   * replaced so its files can go. False when the player is gone.
   */
  setAvatar(id: string, avatar: string | null): Promise<{ previous?: string } | false>;
  playerIdForEmail(email: string): Promise<string | undefined>;
  /** Points the email at the player unless another player already has it; returns its owner. */
  claimEmail(email: string, playerId: string): Promise<string>;
  /** Reserves the handle for the player; false when another player has it. */
  claimHandle(handle: string, playerId: string): Promise<boolean>;
  /** Frees the handle if this player holds it. */
  releaseHandle(handle: string, playerId: string): Promise<void>;
  /**
   * Removes the player, their email and handle (when they still point at this player), and
   * everything kept under them: sessions, uploads, blocks, hearts, post keys and other players'
   * reports of them. Signs, ways, their reports of signs and their reports of other players are the caller's.
   */
  deletePlayer(id: string): Promise<void>;

  putLogin(login: Login): Promise<void>;
  /** Missing once it has expired, even before the table's time-to-live removes it. */
  getLogin(id: string): Promise<Login | undefined>;
  deleteLogin(id: string): Promise<void>;
  /**
   * Counts a try at the code and returns the count, or undefined when the login is gone, expired
   * or has had `max` tries already. One conditional write, so tries arriving at once can't pass `max`.
   */
  addLoginAttempt(id: string, max: number): Promise<number | undefined>;
  /** Deletes the login if it is still there and live; true when this call did, so it's used once. */
  consumeLogin(id: string): Promise<boolean>;

  putSession(session: Session): Promise<void>;
  /** Missing once it has expired. */
  getSession(playerId: string, secretHash: string): Promise<Session | undefined>;
  /** The player's sessions that haven't expired. */
  sessionsOf(playerId: string): Promise<Session[]>;
  deleteSession(playerId: string, secretHash: string): Promise<void>;

  /**
   * Counts one more use of `key` in the window that holds `now` (epoch seconds) and returns the
   * count so far. Windows start on multiples of `seconds`.
   */
  bump(key: string, seconds: number, now: number): Promise<number>;
  /** How many uses of `key` the window that holds `now` has. Counts nothing. */
  count(key: string, seconds: number, now: number): Promise<number>;

  putUpload(upload: Upload): Promise<void>;
  /** Missing once it has expired. */
  getUpload(playerId: string, photoId: string): Promise<Upload | undefined>;
  /**
   * Takes a live upload for the sign being posted, so two posts can't share a photo; false when
   * it is gone, expired or already taken.
   */
  claimUpload(playerId: string, photoId: string, signId: string): Promise<boolean>;
  /** Gives the upload back when the post that took it fails. */
  releaseUpload(playerId: string, photoId: string, signId: string): Promise<void>;
  deleteUpload(playerId: string, photoId: string): Promise<void>;

  putReport(report: Report): Promise<void>;
  getReport(signId: string, playerId: string): Promise<Report | undefined>;
  deleteReport(signId: string, playerId: string): Promise<void>;

  putDuplicate(report: DuplicateReport): Promise<void>;
  getDuplicate(signId: string, playerId: string): Promise<DuplicateReport | undefined>;
  deleteDuplicate(signId: string, playerId: string): Promise<void>;

  /**
   * Keeps a player's report of another player unless that reporter has one of them already; false
   * then, and the first stays as it was. The row is under the reported player, so it goes when they do.
   */
  putPlayerReport(report: PlayerReport): Promise<boolean>;
  getPlayerReport(playerId: string, reporterId: string): Promise<PlayerReport | undefined>;
  deletePlayerReport(playerId: string, reporterId: string): Promise<void>;

  putBlock(block: Block): Promise<void>;
  deleteBlock(playerId: string, blockedId: string): Promise<void>;
  listBlocks(playerId: string): Promise<Block[]>;

  putHeart(heart: Heart): Promise<void>;
  getHeart(playerId: string, signId: string): Promise<Heart | undefined>;
  deleteHeart(playerId: string, signId: string): Promise<void>;
  /** Every heart the player gave. A deleted sign's hearts stay here until the player goes. */
  listHearts(playerId: string): Promise<Heart[]>;

  /**
   * Claims a post's Idempotency-Key for a sign id, for `seconds`. Returns undefined when this
   * call made the claim, or the sign id of the live claim already there.
   */
  claimPost(playerId: string, key: string, signId: string, seconds: number): Promise<string | undefined>;

  /**
   * Takes a lease on `key` for `seconds`, so only one request at a time works on what it names;
   * false while another live lease holds it. `endLease` gives it back early.
   */
  lease(key: string, holder: string, seconds: number): Promise<boolean>;
  endLease(key: string, holder: string): Promise<void>;
  releasePost(playerId: string, key: string): Promise<void>;
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
/** The key a way's math is reserved under on its sign. */
export const wayHash = (text: string): string => createHash('sha256').update(text).digest('hex');
/** The hash of a way's math in any order, so the same way reordered claims the same row. */
export const sameWayHash = (text: string): string => wayHash(sameWayKey(text) ?? text);
/**
 * Every `SAME#` hash a way may hold: today's, and the order-only one its row was written under
 * before the do-nothing identities joined the rule (2026-11-12). They differ only for a way with
 * one of those identities in it. Posting compares a new way with the ways on the sign as they are
 * read, so an old row never lets a twin through; this is so deleting the way frees both.
 */
export const sameWayHashes = (text: string): string[] => [
  ...new Set([sameWayHash(text), wayHash(orderOnlyKey(text) ?? text)])
];

export const emailHash = (email: string): string => createHash('sha256').update(normalizeEmail(email)).digest('hex');

/** The ids of signs merged into others (`merge-signs`), so a seed run never brings one back. */
export const mergedAway = (signs: Sign[]): Set<string> =>
  new Set(signs.flatMap((s) => (s.merged ?? []).map((m) => m.signId)));

/** For seeding and tests: claims the sign's slug, then writes the row. */
export async function addSign(store: Store, sign: Sign): Promise<void> {
  if (!(await store.claimSlug(sign.slug, sign.id))) throw new Error(`slug ${sign.slug} is taken`);
  await store.putSign(sign);
}

/** For seeding and tests: claims the player's handle and email, then writes the row. */
export async function addPlayer(store: Store, player: Player): Promise<void> {
  if (!(await store.claimHandle(player.handle, player.id))) throw new Error(`handle ${player.handle} is taken`);
  if (player.email && (await store.claimEmail(player.email, player.id)) !== player.id) {
    throw new Error(`player ${player.id}'s email belongs to another player`);
  }
  await store.putPlayer(player);
}
