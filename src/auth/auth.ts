// Sign-in by email: a link that opens the app, and a 6-digit code to type when the link can't.
// Anyone can sign up; the first sign-in with an address makes the player. The app keeps a
// bearer token, `rsm_<playerId>_<secret>`, until it signs out; only the secret's hash is stored.

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { fail } from '../api/errors.ts';
import { limit } from '../api/input.ts';
import { ulid } from '../domain/ids.ts';
import { AVATAR_COLORS, type Login, type Player, type Session } from '../domain/types.ts';
import type { Mailer } from '../mail/mailer.ts';
import { signInMail, type SignInFront } from '../mail/signin.ts';
import { emailHash, normalizeEmail, nowSeconds, type Store } from '../store/store.ts';
import { failure, product } from '../product.ts';

export const LOGIN_TTL = 15 * 60;
export const MAX_CODE_ATTEMPTS = 5;
/** A token unused this long ends. Using it pushes the end back, at most once a day. */
export const SESSION_IDLE = 180 * 86400;
export const SESSION_TOUCH = 86400;

/** Sign-in emails an hour: to one address, from one network, and in all. Wrong codes a day per address. */
export const LIMITS = { address: 5, network: 20, total: 200, wrongCodesADay: 20 } as const;

const HOUR = 3600;
const DAY = 86400;
const TOKEN = /^rsm_([0-9A-HJKMNP-TV-Z]{26})_([A-Za-z0-9_-]{43})$/;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A plausible address, normalized, or undefined. */
export function validEmail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const email = normalizeEmail(raw);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}

/**
 * The network a request came from: the IPv4 address, or an IPv6 /64. The address is written out
 * in full first, so one network has one name however its zeros were shortened (`2001:db8:5::1`
 * and `2001:db8:5:0:a:b:c:d` are the same /64).
 */
export function network(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const front = head ? head.split(':') : [];
  const back = tail ? tail.split(':') : [];
  // An IPv4 tail (::ffff:192.0.2.7) stands for two groups.
  const backLength = back.length + (back.at(-1)?.includes('.') ? 1 : 0);
  const groups =
    tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - backLength)).fill('0'), ...back];
  const first = groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ''));
  while (first.length < 4) first.push('0');
  return `${first.join(':')}::/64`;
}

/** What a sign-in started in one browser says when another tries to finish it. */
export const OTHER_BROWSER = 'This sign-in was started in another browser. Finish it there, or sign in again here.';

/**
 * Whether a request may finish a sign-in: any may when the sign-in has no mark (the app's), else
 * only one that carries the mark of the browser that asked.
 */
export function sameBrowser(login: Pick<Login, 'markHash'>, mark: unknown): boolean {
  return !login.markHash || (typeof mark === 'string' && same(sha256(mark), login.markHash));
}

export type SignInLink = (loginId: string, token: string) => string;

/**
 * Sends the link and code. The answer is the same whether or not the address has an account.
 * `mark` is the asking browser's (the website and Quiz): only a request that carries it can finish.
 */
export async function startSignIn(
  deps: {
    store: Store;
    mailer: Mailer;
    link: SignInLink;
    front?: SignInFront;
    carry?: Login['carry'];
    mark?: string;
  },
  rawEmail: unknown,
  ip: string
): Promise<{ loginId: string; expiresIn: number }> {
  const email = validEmail(rawEmail) ?? fail('bad_request', 'email must be an email address');
  const now = nowSeconds();
  const later = 'Too many sign-in emails for now. Try again in an hour.';
  // The network first: a network over its limit uses up no address's allowance, so it can't
  // starve the address's owner of their own sign-in emails.
  await limit(deps.store, `network:${network(ip)}`, LIMITS.network, HOUR, now, later);
  await limit(deps.store, `address:${emailHash(email)}`, LIMITS.address, HOUR, now, later);
  await limit(deps.store, 'total', LIMITS.total, HOUR, now, later);

  const token = randomBytes(32).toString('base64url');
  const code = randomInt(1_000_000).toString().padStart(6, '0');
  const login: Login = {
    id: ulid(),
    email,
    tokenHash: sha256(token),
    codeHash: sha256(code),
    attempts: 0,
    ...(deps.carry && { carry: deps.carry }),
    ...(deps.mark && { markHash: sha256(deps.mark) }),
    createdAt: new Date(now * 1000).toISOString(),
    expiresAt: now + LOGIN_TTL
  };
  await deps.store.putLogin(login);
  const front = deps.front ?? 'app';
  await deps.mailer.send(signInMail(email, deps.link(login.id, token), code, deps.front)).catch((err: unknown) => {
    failure('signin-mail', 'unsent', front);
    throw err;
  });
  product({ action: 'signin-start', front });
  return { loginId: login.id, expiresIn: LOGIN_TTL };
}

const randomHandle = (): string => `p${randomBytes(5).toString('hex')}`;

/**
 * The player for an address, made on its first sign-in. Two first sign-ins at once both write a
 * player, but only one claims the address; the other removes its player and uses the winner.
 */
async function playerFor(store: Store, email: string, now: number): Promise<{ player: Player; isNew: boolean }> {
  const known = await store.playerIdForEmail(email);
  const existing = known && (await store.getPlayer(known));
  if (existing) return { player: existing, isNew: false };
  const fresh: Player = {
    id: ulid(),
    handle: randomHandle(),
    name: '',
    avatarColor: AVATAR_COLORS[randomInt(AVATAR_COLORS.length)],
    email,
    createdAt: new Date(now * 1000).toISOString()
  };
  if (!(await store.claimHandle(fresh.handle, fresh.id))) fail('internal', 'Try signing in again');
  await store.putPlayer(fresh);
  const owner = await store.claimEmail(email, fresh.id);
  if (owner === fresh.id) return { player: fresh, isNew: true };
  await store.deletePlayer(fresh.id);
  return { player: (await store.getPlayer(owner)) ?? fail('internal', 'Try signing in again'), isNew: false };
}

/** Checks the link token or the code and returns a new token, making the player on first sign-in. */
export async function finishSignIn(
  store: Store,
  input: { loginId?: unknown; code?: unknown; token?: unknown; mark?: unknown },
  via: SignInFront
): Promise<{ token: string; player: Player; isNew: boolean }> {
  if (typeof input.loginId !== 'string') fail('bad_request', 'login_id is required');
  const hasCode = typeof input.code === 'string';
  const hasToken = typeof input.token === 'string';
  if (hasCode === hasToken) fail('bad_request', 'Send either code or token');
  if (hasCode && !/^\d{6}$/.test(input.code as string)) fail('bad_request', 'code is six digits');

  const expired = 'That sign-in has ended. Ask for a new code.';
  const login = (await store.getLogin(input.loginId as string)) ?? fail('unauthorized', expired);
  const now = nowSeconds();
  if (hasToken) {
    if (!same(sha256(input.token as string), login.tokenHash)) fail('unauthorized', expired);
  }
  // A sign-in the website or Quiz started is finished only in the browser that asked: a link or a
  // code that reached someone else is no use to them. Said before a try at the code is counted, and
  // the sign-in stays for its own browser.
  if (!sameBrowser(login, input.mark)) fail('unauthorized', OTHER_BROWSER);
  if (!hasToken) {
    // A try is counted before the code is looked at, and only while the login has tries left:
    // however many guesses arrive at once, no more than MAX_CODE_ATTEMPTS are ever compared.
    const attempts = (await store.addLoginAttempt(login.id, MAX_CODE_ATTEMPTS)) ?? fail('unauthorized', expired);
    if (!same(sha256(input.code as string), login.codeHash)) {
      const wrongToday = await store.bump(`wrong:${emailHash(login.email)}`, DAY, now);
      if (attempts >= MAX_CODE_ATTEMPTS || wrongToday > LIMITS.wrongCodesADay) {
        await store.deleteLogin(login.id);
        fail('unauthorized', 'Too many wrong codes. Ask for a new one.');
      }
      fail('unauthorized', "That code isn't right.");
    }
  }
  // Only one request gets to use a login, however many arrive at once.
  if (!(await store.consumeLogin(login.id))) fail('unauthorized', expired);

  const { player, isNew } = await playerFor(store, login.email, now);
  const secret = randomBytes(32).toString('base64url');
  const at = new Date(now * 1000).toISOString();
  await store.putSession({
    playerId: player.id,
    via,
    secretHash: sha256(secret),
    createdAt: at,
    lastUsedAt: at,
    expiresAt: now + SESSION_IDLE
  });
  product({ action: 'signin-finish', front: via, outcome: isNew ? 'new' : 'returning' });
  return { token: `rsm_${player.id}_${secret}`, player, isNew };
}

export type Viewer = { player: Player; session: Session };

/** The player behind an `Authorization: Bearer` header, or undefined when there's no header. */
export async function viewerFor(store: Store, header: string | undefined): Promise<Viewer | undefined> {
  if (!header) return undefined;
  const ended = 'That token has ended. Sign in again.';
  const match = /^Bearer (\S+)$/.exec(header)?.[1].match(TOKEN) ?? fail('unauthorized', ended);
  const [, playerId, secret] = match;
  const session = (await store.getSession(playerId, sha256(secret))) ?? fail('unauthorized', ended);
  const player = (await store.getPlayer(playerId)) ?? fail('unauthorized', ended);
  const now = nowSeconds();
  if (now - Date.parse(session.lastUsedAt) / 1000 > SESSION_TOUCH) {
    session.lastUsedAt = new Date(now * 1000).toISOString();
    session.expiresAt = now + SESSION_IDLE;
    await store.putSession(session);
  }
  return { player, session };
}

export async function signOut(store: Store, viewer: Viewer): Promise<void> {
  await store.deleteSession(viewer.player.id, viewer.session.secretHash);
}
