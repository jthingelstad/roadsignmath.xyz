// The server's side of Tinylytics (https://tinylytics.app/docs/api): hearts are kudos at a sign's
// path, and the iPhone app's screen views go to the app's own App Analytics site. The website's own
// counting is the script in src/web/tinylytics.ts and needs no key; hearts need the full-access
// key, TINYLYTICS_API_KEY in the runtime secret. Without the key every kudo call fails as `off`, and
// hearts go quietly without. App views need no key: App Analytics' collector takes them by the app
// site's public uid. The key never leaves this file: no error, log line or answer carries it, and a
// failure is described by its status code or its error's name alone.

/** The site's numeric id in Tinylytics (its public uid is in src/web/tinylytics.ts). */
export const TINYLYTICS_SITE_ID = 1525;

/**
 * The iPhone app's own site in Tinylytics, an App Analytics site (Jamie, 2026-12-02: "Approved:
 * create a Tinylytics App Analytics site for the Road Sign Math iPhone app and point
 * roadsignmath.xyz's app screen-view hand-off at it"). Its uid is public, like the website's; it
 * keeps no country and no daily actives, since every view reaches it from this server.
 */
export const APP_SITE_UID = 'reruJEj4sFyy9199uXnD';

const BASE = 'https://tinylytics.app/api/v1';
/** App Analytics' collector (https://tinylytics.app/docs/app-analytics): no key, 202 when taken. */
const COLLECTOR = 'https://tinylytics.app/collector/app';
/** Tinylytics refuses a request without a User-Agent. */
const USER_AGENT = 'roadsignmath.xyz (+https://roadsignmath.xyz)';
/** The first day a kudo can be on a sign: the hearts are as old as this server. */
export const KUDOS_SINCE = '2026-10-01';
/** Days in one kudos read; Tinylytics reads at most 730 days at a time. */
const WINDOW_DAYS = 700;
const PAGE = 1000;
/** How long a read key is trusted before it is read again, and how soon a missing one is looked for. */
const KEY_KEEP = 60 * 60 * 1000;
const KEY_RETRY = 5 * 60 * 1000;

export type Kudo = { uid: string; path: string };

/** A batch of the app's screen views: their paths, and the app's build when the request said. */
export type Screens = { paths: string[]; appVersion?: string };

/**
 * An app screen's path: `/`, or one or two parts of lowercase letters, digits and hyphens, the
 * same as the website's page for that screen where it has one (`/signs/<slug>`).
 */
export const VIEW_PATH = /^\/(?:[a-z0-9-]{1,80}(?:\/[a-z0-9-]{1,80})?)?$/;

/** Tinylytics couldn't be asked: no key (`off`), or it failed or didn't answer in time. */
export class TinylyticsUnavailable extends Error {
  constructor(
    message: string,
    readonly off = false
  ) {
    super(message);
  }
}

export interface Tinylytics {
  /** Adds a kudo with this uid at the path. */
  addKudo(path: string, uid: string, timeoutMs?: number): Promise<void>;
  /** Removes the kudo with this uid; one already gone counts as removed. */
  removeKudo(uid: string, timeoutMs?: number): Promise<void>;
  /** Every kudo on the site since KUDOS_SINCE, or only those at `path`. */
  kudos(path?: string, timeoutMs?: number): Promise<Kudo[]>;
  /** Counts the app's screen views on its App Analytics site. */
  countScreens(screens: Screens, timeoutMs?: number): Promise<void>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** [start, end] dates from `since` to `today`, each at most WINDOW_DAYS long. */
export function kudoWindows(since: string, today: string): [string, string][] {
  const out: [string, string][] = [];
  const end = Date.parse(`${today}T00:00:00Z`);
  for (let start = Date.parse(`${since}T00:00:00Z`); start <= end; start += WINDOW_DAYS * 86400_000) {
    out.push([day(start), day(Math.min(end, start + (WINDOW_DAYS - 1) * 86400_000))]);
  }
  return out;
}

/** The live client: reads the key when first needed, and again now and then. */
export class KeyedTinylytics implements Tinylytics {
  private key?: { value: Promise<string | undefined>; until: number };

  constructor(
    private readonly readKey: () => Promise<string | undefined>,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
    private readonly site = TINYLYTICS_SITE_ID,
    private readonly now: () => number = Date.now,
    private readonly appSite = APP_SITE_UID
  ) {}

  private async apiKey(): Promise<string> {
    const now = this.now();
    if (!this.key || this.key.until <= now) this.key = { value: this.readKey(), until: now + KEY_KEEP };
    let key: string | undefined;
    try {
      key = await this.key.value;
    } catch (err) {
      this.key = undefined;
      // The error's name only: a message from reading the secret is never logged.
      console.error({ event: 'tinylytics-key', outcome: (err as Error).name });
      throw new TinylyticsUnavailable('The Tinylytics key could not be read');
    }
    if (!key) {
      this.key.until = Math.min(this.key.until, now + KEY_RETRY);
      throw new TinylyticsUnavailable('There is no Tinylytics key', true);
    }
    return key;
  }

  private async call(method: string, path: string, body: unknown, timeoutMs: number) {
    // One deadline for the whole call, reading the key included.
    const signal = AbortSignal.timeout(timeoutMs);
    const late = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new TinylyticsUnavailable('The Tinylytics key took too long')), {
        once: true
      })
    );
    late.catch(() => undefined);
    const key = await Promise.race([this.apiKey(), late]);
    let res: Response;
    try {
      res = await this.fetcher(`${BASE}/sites/${this.site}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal
      });
    } catch (err) {
      throw new TinylyticsUnavailable(`Tinylytics didn't answer (${(err as Error).name})`);
    }
    // A key that stopped working is read again on the next call, in case it was replaced.
    if (res.status === 401) this.key = undefined;
    const json = (await res.json().catch(() => undefined)) as unknown;
    return { status: res.status, json };
  }

  private static failed(what: string, status: number): never {
    throw new TinylyticsUnavailable(`Tinylytics answered ${status} to ${what}`);
  }

  async addKudo(path: string, uid: string, timeoutMs = 4000): Promise<void> {
    const { status } = await this.call('POST', '/kudos', { path, custom_uid: uid }, timeoutMs);
    // 202 means Tinylytics ignored it (an ignore rule), so no kudo was made.
    if (status !== 201) KeyedTinylytics.failed('a new kudo', status);
  }

  async removeKudo(uid: string, timeoutMs = 4000): Promise<void> {
    const { status } = await this.call('DELETE', `/kudos/${encodeURIComponent(uid)}`, undefined, timeoutMs);
    if (status !== 200 && status !== 404) KeyedTinylytics.failed('removing a kudo', status);
  }

  async kudos(path?: string, timeoutMs = 4000): Promise<Kudo[]> {
    const out: Kudo[] = [];
    for (const [start, end] of kudoWindows(KUDOS_SINCE, day(this.now()))) {
      for (let page = 1; ; page++) {
        const query = new URLSearchParams({
          start_date: start,
          end_date: end,
          per_page: String(PAGE),
          page: String(page),
          ...(path ? { path } : {})
        });
        const { status, json } = await this.call('GET', `/kudos?${query}`, undefined, timeoutMs);
        if (status !== 200) KeyedTinylytics.failed('reading kudos', status);
        const answer = json as { kudos?: { uid?: unknown; path?: unknown }[]; pagination?: { total_pages?: unknown } };
        if (!Array.isArray(answer?.kudos)) KeyedTinylytics.failed('reading kudos (no list)', status);
        for (const k of answer.kudos!) {
          if (typeof k?.uid === 'string' && typeof k.path === 'string') out.push({ uid: k.uid, path: k.path });
        }
        const pages = Number(answer.pagination?.total_pages ?? 1);
        if (!(page < pages) || answer.kudos!.length === 0) break;
      }
    }
    return out;
  }

  async countScreens({ paths, appVersion }: Screens, timeoutMs = 2000): Promise<void> {
    if (!paths.length) return;
    // One event per screen, with how many times it was seen in this batch.
    const counts = new Map<string, number>();
    for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
    const body = {
      platform: 'iOS',
      ...(appVersion ? { app_version: appVersion } : {}),
      events: [...counts].map(([name, count]) => ({ kind: 'screen', name, count }))
    };
    let res: Response;
    try {
      res = await this.fetcher(`${COLLECTOR}/${encodeURIComponent(this.appSite)}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      throw new TinylyticsUnavailable(`Tinylytics didn't answer (${(err as Error).name})`);
    }
    if (res.status !== 202) KeyedTinylytics.failed('app views', res.status);
  }
}
