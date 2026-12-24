import type {
  Block,
  CoFind,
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
import {
  addPlayer,
  addSign,
  emailHash,
  nowSeconds,
  type PlayerChanges,
  type SignChanges,
  type Store
} from './store.ts';
import { sameWayKey } from '../domain/equation.ts';

const copy = <T>(value: T): T => structuredClone(value);
/** The same way in any order, beside the exact math in `wayTexts`. */
const sameKey = (way: Way): string => `${way.signId}/same:${sameWayKey(way.text) ?? way.text}`;

export class MemoryStore implements Store {
  private signs = new Map<string, Sign>();
  private ways = new Map<string, Way[]>();
  private players = new Map<string, Player>();
  private emails = new Map<string, string>();
  private handles = new Map<string, string>();
  private slugs = new Map<string, string>();
  /** A slug a merge moved, to the sign it was first claimed for. */
  private movedSlugs = new Map<string, string>();
  private logins = new Map<string, Login>();
  private sessions = new Map<string, Session>();
  private counters = new Map<string, number>();
  private uploads = new Map<string, Upload>();
  private reports = new Map<string, Report>();
  private duplicates = new Map<string, DuplicateReport>();
  /** By `<reported>/<reporter>`, so a player's delete takes the reports of them with it. */
  private playerReports = new Map<string, PlayerReport>();
  private blocks = new Map<string, Block>();
  private hearts = new Map<string, Heart>();
  private claims = new Map<string, { signId: string; expiresAt: number }>();
  private wayTexts = new Map<string, string>();
  private coFinds = new Map<string, CoFind>();
  private leases = new Map<string, { holder: string; expiresAt: number }>();

  async allSigns(): Promise<Sign[]> {
    return [...this.signs.values()].map(copy);
  }

  async getSign(id: string): Promise<Sign | undefined> {
    const sign = this.signs.get(id);
    return sign && copy(sign);
  }

  async putSign(sign: Sign): Promise<void> {
    this.signs.set(sign.id, copy(sign));
  }

  async updateSign(id: string, changes: SignChanges): Promise<boolean> {
    const sign = this.signs.get(id);
    if (!sign) return false;
    for (const [field, value] of Object.entries(copy(changes))) {
      if (value === null) delete (sign as Record<string, unknown>)[field];
      else if (value !== undefined) (sign as Record<string, unknown>)[field] = value;
    }
    return true;
  }

  async claimSlug(slug: string, signId: string): Promise<boolean> {
    if (!this.slugs.has(slug)) this.slugs.set(slug, signId);
    return this.slugs.get(slug) === signId;
  }

  async releaseSlug(slug: string, signId: string): Promise<void> {
    if (this.slugs.get(slug) === signId) this.slugs.delete(slug);
  }

  async slugHolder(slug: string): Promise<{ signId: string; movedFrom?: string } | undefined> {
    const signId = this.slugs.get(slug);
    if (signId === undefined) return undefined;
    const movedFrom = this.movedSlugs.get(slug);
    return movedFrom ? { signId, movedFrom } : { signId };
  }

  async moveSlug(slug: string, fromId: string, toId: string): Promise<boolean> {
    const holder = this.slugs.get(slug);
    if (holder === toId) return true;
    if (holder !== fromId) return false;
    this.slugs.set(slug, toId);
    if (!this.movedSlugs.has(slug)) this.movedSlugs.set(slug, fromId);
    return true;
  }

  async deleteSign(id: string): Promise<void> {
    const sign = this.signs.get(id);
    if (sign && this.slugs.get(sign.slug) === id) this.slugs.delete(sign.slug);
    this.signs.delete(id);
    this.ways.delete(id);
    for (const key of this.wayTexts.keys()) if (key.startsWith(`${id}/`)) this.wayTexts.delete(key);
    for (const [key, report] of this.reports) if (report.signId === id) this.reports.delete(key);
    for (const [key, report] of this.duplicates) if (report.signId === id) this.duplicates.delete(key);
    for (const [key, coFind] of this.coFinds) if (coFind.signId === id) this.coFinds.delete(key);
  }

  async listWays(signId: string): Promise<Way[]> {
    return (this.ways.get(signId) ?? []).map(copy).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async claimWay(signId: string, text: string, wayId: string): Promise<boolean> {
    const key = `${signId}/${text}`;
    if (!this.wayTexts.has(key)) this.wayTexts.set(key, wayId);
    return this.wayTexts.get(key) === wayId;
  }

  async putWay(way: Way): Promise<void> {
    const list = (this.ways.get(way.signId) ?? []).filter((w) => w.id !== way.id);
    list.push(copy(way));
    this.ways.set(way.signId, list);
  }

  async deleteWay(way: Way): Promise<void> {
    for (const key of [`${way.signId}/${way.text}`, sameKey(way)])
      if (this.wayTexts.get(key) === way.id) this.wayTexts.delete(key);
    this.ways.set(
      way.signId,
      (this.ways.get(way.signId) ?? []).filter((w) => w.id !== way.id)
    );
  }

  async addWay(way: Way): Promise<'added' | 'taken' | 'reordered' | 'gone'> {
    const sign = this.signs.get(way.signId);
    const held = this.wayTexts.get(`${way.signId}/${way.text}`);
    if (held !== undefined && held !== way.id) return 'taken';
    const same = this.wayTexts.get(sameKey(way));
    if (same !== undefined && same !== way.id) return 'reordered';
    if (!sign) return 'gone';
    this.wayTexts.set(`${way.signId}/${way.text}`, way.id);
    this.wayTexts.set(sameKey(way), way.id);
    await this.putWay(way);
    sign.wayCount = (sign.wayCount ?? 0) + 1;
    sign.firstWay ??= { text: way.text, value: way.value, playerId: way.playerId };
    return 'added';
  }

  async listCoFinds(signId: string): Promise<CoFind[]> {
    return [...this.coFinds.values()]
      .filter((c) => c.signId === signId)
      .map(copy)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addCoFind(coFind: CoFind, way: Way): Promise<'added' | 'already' | 'gone'> {
    const key = `${coFind.signId}/${coFind.wayId}/${coFind.playerId}`;
    if (this.coFinds.has(key)) return 'already';
    if (!(this.ways.get(way.signId) ?? []).some((w) => w.id === way.id)) return 'gone';
    if (!this.players.has(coFind.playerId)) return 'gone';
    this.coFinds.set(key, copy(coFind));
    return 'added';
  }

  async deleteCoFind(coFind: CoFind): Promise<void> {
    this.coFinds.delete(`${coFind.signId}/${coFind.wayId}/${coFind.playerId}`);
  }

  async allPlayers(): Promise<Player[]> {
    return [...this.players.values()].map(copy);
  }

  async getPlayer(id: string): Promise<Player | undefined> {
    const player = this.players.get(id);
    return player && copy(player);
  }

  async putPlayer(player: Player): Promise<void> {
    this.players.set(player.id, copy(player));
  }

  async updatePlayer(id: string, changes: PlayerChanges, onlyIfUnnamed = false): Promise<boolean> {
    const player = this.players.get(id);
    if (!player || (onlyIfUnnamed && player.name)) return false;
    if (changes.name !== undefined) player.name = changes.name;
    if (changes.handle !== undefined) player.handle = changes.handle;
    for (const field of ['bio', 'website', 'home'] as const) {
      if (changes[field] === null) delete player[field];
      else if (changes[field] !== undefined) player[field] = changes[field];
    }
    return true;
  }

  async setNewsletterTags(id: string, tags: string[]): Promise<void> {
    const player = this.players.get(id);
    if (player) player.newsletterTags = [...tags];
  }

  async setAvatar(id: string, avatar: string | null): Promise<{ previous?: string } | false> {
    const player = this.players.get(id);
    if (!player) return false;
    const previous = player.avatar;
    if (avatar === null) delete player.avatar;
    else player.avatar = avatar;
    return { previous };
  }

  async claimEmail(email: string, playerId: string): Promise<string> {
    const key = emailHash(email);
    if (!this.emails.has(key)) this.emails.set(key, playerId);
    return this.emails.get(key)!;
  }

  async claimHandle(handle: string, playerId: string): Promise<boolean> {
    if (!this.handles.has(handle)) this.handles.set(handle, playerId);
    return this.handles.get(handle) === playerId;
  }

  async releaseHandle(handle: string, playerId: string): Promise<void> {
    if (this.handles.get(handle) === playerId) this.handles.delete(handle);
  }

  async playerIdForEmail(email: string): Promise<string | undefined> {
    return this.emails.get(emailHash(email));
  }

  async deletePlayer(id: string): Promise<void> {
    const player = this.players.get(id);
    if (player?.email && this.emails.get(emailHash(player.email)) === id) this.emails.delete(emailHash(player.email));
    if (player) await this.releaseHandle(player.handle, id);
    this.players.delete(id);
    const prefix = `${id}/`;
    for (const map of [this.sessions, this.uploads, this.blocks, this.hearts, this.claims, this.playerReports]) {
      for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    }
  }

  async putLogin(login: Login): Promise<void> {
    this.logins.set(login.id, copy(login));
  }

  async getLogin(id: string): Promise<Login | undefined> {
    const login = this.logins.get(id);
    return login && login.expiresAt > nowSeconds() ? copy(login) : undefined;
  }

  async deleteLogin(id: string): Promise<void> {
    this.logins.delete(id);
  }

  async addLoginAttempt(id: string, max: number): Promise<number | undefined> {
    const login = this.logins.get(id);
    if (!login || login.expiresAt <= nowSeconds() || login.attempts >= max) return undefined;
    login.attempts += 1;
    return login.attempts;
  }

  async consumeLogin(id: string): Promise<boolean> {
    const login = this.logins.get(id);
    if (!login || login.expiresAt <= nowSeconds()) return false;
    this.logins.delete(id);
    return true;
  }

  async putSession(session: Session): Promise<void> {
    this.sessions.set(`${session.playerId}/${session.secretHash}`, copy(session));
  }

  async getSession(playerId: string, secretHash: string): Promise<Session | undefined> {
    const session = this.sessions.get(`${playerId}/${secretHash}`);
    return session && session.expiresAt > nowSeconds() ? copy(session) : undefined;
  }

  async deleteSession(playerId: string, secretHash: string): Promise<void> {
    this.sessions.delete(`${playerId}/${secretHash}`);
  }

  async sessionsOf(playerId: string): Promise<Session[]> {
    const now = nowSeconds();
    return [...this.sessions.values()].filter((s) => s.playerId === playerId && s.expiresAt > now).map(copy);
  }

  async bump(key: string, seconds: number, now: number): Promise<number> {
    const k = `${key}@${now - (now % seconds)}`;
    const count = (this.counters.get(k) ?? 0) + 1;
    this.counters.set(k, count);
    return count;
  }

  async count(key: string, seconds: number, now: number): Promise<number> {
    return this.counters.get(`${key}@${now - (now % seconds)}`) ?? 0;
  }

  async putUpload(upload: Upload): Promise<void> {
    this.uploads.set(`${upload.playerId}/${upload.photoId}`, copy(upload));
  }

  async getUpload(playerId: string, photoId: string): Promise<Upload | undefined> {
    const upload = this.uploads.get(`${playerId}/${photoId}`);
    return upload && upload.expiresAt > nowSeconds() ? copy(upload) : undefined;
  }

  async claimUpload(playerId: string, photoId: string, signId: string): Promise<boolean> {
    const upload = this.uploads.get(`${playerId}/${photoId}`);
    if (!upload || upload.expiresAt <= nowSeconds() || upload.signId) return false;
    upload.signId = signId;
    return true;
  }

  async releaseUpload(playerId: string, photoId: string, signId: string): Promise<void> {
    const upload = this.uploads.get(`${playerId}/${photoId}`);
    if (upload?.signId === signId) delete upload.signId;
  }

  async deleteUpload(playerId: string, photoId: string): Promise<void> {
    this.uploads.delete(`${playerId}/${photoId}`);
  }

  async putReport(report: Report): Promise<void> {
    this.reports.set(`${report.signId}/${report.playerId}`, copy(report));
  }

  async getReport(signId: string, playerId: string): Promise<Report | undefined> {
    const report = this.reports.get(`${signId}/${playerId}`);
    return report && copy(report);
  }

  async deleteReport(signId: string, playerId: string): Promise<void> {
    this.reports.delete(`${signId}/${playerId}`);
  }

  async putDuplicate(report: DuplicateReport): Promise<void> {
    this.duplicates.set(`${report.signId}/${report.playerId}`, copy(report));
  }

  async getDuplicate(signId: string, playerId: string): Promise<DuplicateReport | undefined> {
    const report = this.duplicates.get(`${signId}/${playerId}`);
    return report && copy(report);
  }

  async deleteDuplicate(signId: string, playerId: string): Promise<void> {
    this.duplicates.delete(`${signId}/${playerId}`);
  }

  async putPlayerReport(report: PlayerReport): Promise<boolean> {
    const key = `${report.playerId}/${report.reporterId}`;
    if (this.playerReports.has(key)) return false;
    this.playerReports.set(key, copy(report));
    return true;
  }

  async getPlayerReport(playerId: string, reporterId: string): Promise<PlayerReport | undefined> {
    const report = this.playerReports.get(`${playerId}/${reporterId}`);
    return report && copy(report);
  }

  async deletePlayerReport(playerId: string, reporterId: string): Promise<void> {
    this.playerReports.delete(`${playerId}/${reporterId}`);
  }

  async putBlock(block: Block): Promise<void> {
    this.blocks.set(`${block.playerId}/${block.blockedId}`, copy(block));
  }

  async deleteBlock(playerId: string, blockedId: string): Promise<void> {
    this.blocks.delete(`${playerId}/${blockedId}`);
  }

  async listBlocks(playerId: string): Promise<Block[]> {
    return [...this.blocks.values()].filter((b) => b.playerId === playerId).map(copy);
  }

  async putHeart(heart: Heart): Promise<void> {
    this.hearts.set(`${heart.playerId}/${heart.signId}`, copy(heart));
  }

  async getHeart(playerId: string, signId: string): Promise<Heart | undefined> {
    const heart = this.hearts.get(`${playerId}/${signId}`);
    return heart && copy(heart);
  }

  async deleteHeart(playerId: string, signId: string): Promise<void> {
    this.hearts.delete(`${playerId}/${signId}`);
  }

  async listHearts(playerId: string): Promise<Heart[]> {
    return [...this.hearts.values()].filter((h) => h.playerId === playerId).map(copy);
  }

  async claimPost(playerId: string, key: string, signId: string, seconds: number): Promise<string | undefined> {
    const k = `${playerId}/${key}`;
    const now = nowSeconds();
    const held = this.claims.get(k);
    if (held && held.expiresAt > now) return held.signId;
    this.claims.set(k, { signId, expiresAt: now + seconds });
    return undefined;
  }

  async releasePost(playerId: string, key: string): Promise<void> {
    this.claims.delete(`${playerId}/${key}`);
  }

  async lease(key: string, holder: string, seconds: number): Promise<boolean> {
    const now = nowSeconds();
    const held = this.leases.get(key);
    if (held && held.expiresAt > now && held.holder !== holder) return false;
    this.leases.set(key, { holder, expiresAt: now + seconds });
    return true;
  }

  async endLease(key: string, holder: string): Promise<void> {
    if (this.leases.get(key)?.holder === holder) this.leases.delete(key);
  }

  /** For `npm run dev`: everything, to save between runs. */
  snapshot(): { signs: Sign[]; ways: Way[]; players: Player[] } {
    return {
      signs: [...this.signs.values()],
      ways: [...this.ways.values()].flat(),
      players: [...this.players.values()]
    };
  }

  static async from(data: { signs: Sign[]; ways: Way[]; players: Player[] }): Promise<MemoryStore> {
    const store = new MemoryStore();
    for (const p of data.players) await addPlayer(store, p);
    for (const s of data.signs) await addSign(store, s);
    for (const w of data.ways) {
      await store.claimWay(w.signId, w.text, w.id);
      await store.putWay(w);
    }
    return store;
  }
}
