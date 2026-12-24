// The website's frame and the pieces its pages share, as the design draws them: the skip link, the
// header with the Road Sign Math logo and Map / Signs / Players / About, the footer pointing at the
// first era's archive and the licence, avatars, the green sign plate the math sits on, and the map
// with its pins. Every page's <main> is `id="main"`, where the skip link goes.

import type { FC, PropsWithChildren } from 'hono/jsx';
import { APP_STORE_BADGE_SIZE } from './app-store-badge.ts';
import { BRAND_VERSION, LOCKUP_SIZE } from './brand.ts';
import { LICENSE } from './data.ts';
import { mathSvg } from './math.ts';
import { CARD_HEIGHT, CARD_WIDTH, type Card } from './share.ts';
import { TINYLYTICS_SCRIPT, TINYLYTICS_SITE } from './tinylytics.ts';

export const ARCHIVE_URL = 'https://thingelstad.xyz/things/road-sign-math/';
/** The iPhone app's App Store id, which the Smart App Banner names. */
export const APP_STORE_ID = '6829058896';
/** The iPhone app on the App Store: where every "Get the app" ends up. */
export const APP_STORE_URL = `https://apps.apple.com/us/app/road-sign-math/id${APP_STORE_ID}`;
/** The public TestFlight invite for Jamie's Beta group: early builds, for players who want them first. */
export const TESTFLIGHT_URL = 'https://testflight.apple.com/join/Httdw7ZY';
/**
 * Where new signs are syndicated: Road Sign Math's own accounts. Every page names them with
 * `rel="me"`, which is how Mastodon verifies the profile's link to this site.
 */
export const FOLLOW = [
  { name: 'Mastodon', handle: '@roadsignmath@mastodon.social', url: 'https://mastodon.social/@roadsignmath' },
  { name: 'Bluesky', handle: '@roadsignmath.xyz', url: 'https://bsky.app/profile/roadsignmath.xyz' }
] as const;

/** The design's colours, with a dark set beside them. */
const STYLE = `
:root { color-scheme: light dark; --ink: #18201C; --ink2: #3B4540; --soft: #55605A; --line: #D8DED9; --line2: #B9C3BB;
  --rule: #E6EAE6; --page: #FFFFFF; --ground: #F3F5F2; --card: #FFFFFF; --photo: #DDE3DD; --green: #006348;
  --green-dark: #004A36; --green-ink: #006348; --tint: #E3EFE9; --yellow: #F2B300; --heart: #B01C33; --heart-soft: #FBE9EC;
  --chip-on: #18201C; --chip-on-ink: #FFFFFF; }
@media (prefers-color-scheme: dark) {
  :root { --ink: #E8EFEB; --ink2: #C3CEC8; --soft: #9FB0A7; --line: #2C3A33; --line2: #3F5048; --rule: #24302A;
    --page: #101713; --ground: #151E19; --card: #18221D; --photo: #24302A; --green: #006348; --green-dark: #004A36;
    --green-ink: #5CC395; --tint: #CFE3D8; --heart: #E0566B; --heart-soft: #3A1D23; --chip-on: #E8EFEB; --chip-on-ink: #101713; }
}
* { box-sizing: border-box; }
@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }
/* Readers who ask for less motion get none: no smooth scrolling, transitions or animations. */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
body { margin: 0; background: var(--page); color: var(--ink); font: 16px/1.5 Overpass, system-ui, -apple-system, sans-serif; }
a { color: var(--green-ink); }
a:hover { color: var(--ink); }
img { max-width: 100%; }
.wrap { max-width: 1280px; margin: 0 auto; padding-left: 16px; padding-right: 16px; }
@media (min-width: 700px) { .wrap { padding-left: 24px; padding-right: 24px; } }
.mono { font-family: 'Overpass Mono', ui-monospace, monospace; }
.soft { color: var(--soft); }
h1, h2, h3 { font-weight: 900; letter-spacing: -0.01em; }
:focus-visible { outline: 3px solid var(--yellow); outline-offset: 2px; }
.skip { position: absolute; left: 12px; top: -80px; z-index: 10; padding: 10px 16px; border-radius: 8px; background: var(--yellow);
  color: #18201C; font-weight: 800; text-decoration: none; }
.skip:focus { top: 12px; color: #18201C; }

.top { border-bottom: 1px solid var(--line); background: var(--page); }
.top .wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 28px; padding-top: 10px; padding-bottom: 10px; }
.brand { display: block; flex: 0 0 auto; }
.lockup { display: block; }
.lockup img { display: block; height: 44px; width: auto; }
.top nav { display: flex; flex-wrap: wrap; gap: 0 24px; flex: 1 1 auto; font-weight: 700; order: 3; width: 100%; }
.top nav a { color: var(--ink); text-decoration: none; padding: 10px 0; border-bottom: 3px solid transparent; }
.top nav a[aria-current] { border-bottom-color: var(--green); }
@media (min-width: 760px) { .top nav { order: 0; width: auto; } }
/* On a phone the logo and Get the app share the first row and the links take the second: a
   smaller logo and button leave room at 375 px. */
@media (max-width: 759px) {
  .top .wrap { column-gap: 12px; }
  .top .lockup img { height: 34px; }
  .top .get { flex: 0 0 auto; padding: 0 14px; font-size: 15px; }
}
.get { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 18px; border-radius: 10px;
  background: var(--green); color: #fff; font-weight: 800; text-decoration: none; margin-left: auto; }
.get:hover { background: var(--green-dark); color: #fff; }
.get[aria-current] { background: var(--green-dark); box-shadow: 0 0 0 2px var(--page), 0 0 0 4px var(--green-dark); }
.appstore { display: inline-block; align-self: flex-start; border-radius: 10px; line-height: 0; }
.appstore img { display: block; width: auto; height: 54px; }
.appstore:focus-visible { outline: 3px solid #F2B300; outline-offset: 4px; }

.foot { border-top: 1px solid var(--line); }
.foot .wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 16px 28px; padding-top: 28px; padding-bottom: 40px;
  font-size: 15px; color: var(--ink2); }
.foot p { margin: 0; flex: 1 1 320px; line-height: 1.5; }
.foot .lockup img { height: 32px; }
.foot nav { display: flex; flex-wrap: wrap; gap: 8px 20px; font-weight: 700; }

.avatar { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%;
  color: #fff; font-weight: 900; width: 36px; height: 36px; }
.avatar.ink { color: #18201C; }
.avatar.photo { overflow: hidden; background: var(--line); }
.avatar.photo img { display: block; width: 100%; height: 100%; object-fit: cover; }
/* The darkest avatar colour is close to the dark page's: a faint ring keeps every letter's circle in sight. */
@media (prefers-color-scheme: dark) { .avatar:not(.photo) { box-shadow: inset 0 0 0 1px rgba(255,255,255,.22); } }
.plate { background: var(--green); border-radius: 14px; padding: 4px; }
.plate > span { display: block; border: 2.5px solid #fff; border-radius: 10px; padding: 12px; color: #fff; text-align: center;
  font-weight: 800; font-size: 21px; line-height: 1.3; overflow-x: auto; }
.plate svg { max-width: 100%; height: auto; vertical-align: middle; }
.eq { font-weight: 700; color: var(--green-ink); }

.map { position: relative; width: 100%; aspect-ratio: 975 / 610; background: var(--card); border: 1px solid var(--line);
  border-radius: 16px; overflow: hidden; }
.map > img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.pin { position: absolute; transform: translate(-50%, -50%); width: 24px; height: 24px; padding: 0; border-radius: 50%;
  border: 3px solid #fff; background: var(--green); color: #fff; font: inherit; font-size: 14px; font-weight: 900; line-height: 1;
  display: flex; align-items: center; justify-content: center; text-decoration: none; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
.pin.many { width: 32px; height: 32px; }
.pin:hover { color: #fff; background: var(--green-dark); }
.pin[aria-current], .pin.on { box-shadow: 0 0 0 3px var(--yellow), 0 2px 6px rgba(0,0,0,.4); z-index: 1; }
/* On a phone the map is a third the size, so the dots shrink to stay apart. */
@media (max-width: 599px) { .pin { width: 16px; height: 16px; border-width: 2px; font-size: 11px; } .pin.many { width: 22px; height: 22px; } }
/* On the map a dot is sized to the map, so pins that are apart stay apart at every width (GATHER in map.ts). */
.map { container-type: inline-size; }
.map .pin { width: clamp(10px, 2.6cqw, 24px); height: clamp(10px, 2.6cqw, 24px); border-width: clamp(2px, 0.33cqw, 3px);
  font-size: clamp(9px, 1.55cqw, 14px); }
.map .pin.many { width: clamp(14px, 3.4cqw, 32px); height: clamp(14px, 3.4cqw, 32px); }
/* A bigger target than the dot, for fingers. */
.pin::after { content: ''; position: absolute; inset: -10px; border-radius: 50%; }

.tiles { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 28px 20px; }
.tile > a { display: flex; flex-direction: column; gap: 8px; text-decoration: none; color: var(--ink); }
.tile .shot { position: relative; display: block; }
.tile img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; border-radius: 12px; display: block; background: var(--photo); }
.tile .words { display: flex; flex-direction: column; gap: 2px; }
.tile strong { font-size: 17px; }
.tile .eq { font-size: 15px; }
.tile .soft { font-size: 14px; }
.tile .heart { margin-top: 8px; }
.tile .eq { overflow-wrap: anywhere; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.sep { display: inline-block; width: 4px; height: 4px; border-radius: 50%; background: currentColor; vertical-align: middle;
  margin: 0 6px 3px; }
.mj { display: inline-block; max-width: 100%; vertical-align: middle; }
.mj svg { max-width: 100%; height: auto; vertical-align: middle; }
@media (max-width: 599px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 12px; } .tile strong { font-size: 15px; } .tile .eq { font-size: 14px; } .tile .soft { font-size: 13px; } }
.dist { position: absolute; left: 10px; top: 10px; padding: 3px 9px 1px; border-radius: 8px; background: #fff; color: #18201C;
  font-size: 13px; font-weight: 700; }
`;

/** The heart buttons, only on pages that load Tinylytics' script (it fills them in). */
const HEART_STYLE = `.kudo { font: inherit; font-size: 15px; line-height: 1; color: var(--ink); background: transparent;
  border: 1px solid var(--line2); border-radius: 999px; padding: 7px 12px; min-width: 56px; min-height: 36px; cursor: pointer; }
.kudo:empty::before { content: "❤️"; opacity: .45; }
.kudo:hover { border-color: var(--heart); }
.kudo.did_select { border-color: var(--heart); background: var(--heart-soft); cursor: default; }
`;

/**
 * Hearts fill in as their cards come into view, not all at once: a heart is a `kudo` button, and
 * Tinylytics' script fills only the ones marked `tinylytics_kudos` (one count request each). This
 * marks the hearts near the screen and asks the script to fill them, first taking the mark off the
 * ones it has already filled so it doesn't ask for their counts again. A heart with the mark from
 * the start (the sign page's own) is filled when the script loads. Cards added later (Show more on
 * /signs) send `rsm:cards` on the document to be watched too.
 */
export const HEART_SCRIPT = `
(() => {
  const waiting = new Set();
  let soon = 0;
  const done = (b) => b.dataset.tinylyticsKudosBound === 'true' || b.classList.contains('did_select');
  const fill = () => {
    soon = 0;
    const t = window.tinylytics;
    const ready = t && typeof t.triggerUpdate === 'function';
    if (ready) document.querySelectorAll('.kudo.tinylytics_kudos').forEach((b) => { if (done(b)) b.classList.remove('tinylytics_kudos'); });
    waiting.forEach((b) => b.classList.add('tinylytics_kudos'));
    waiting.clear();
    if (ready) t.triggerUpdate();
  };
  const want = (b) => { waiting.add(b); if (!soon) soon = setTimeout(fill, 150); };
  const seen = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => entries.forEach((e) => {
        if (e.isIntersecting) { seen.unobserve(e.target); want(e.target); }
      }), { rootMargin: '300px 0px' })
    : null;
  const watch = () => document.querySelectorAll('.kudo:not(.tinylytics_kudos):not([data-watched])').forEach((b) => {
    b.dataset.watched = '';
    if (seen) seen.observe(b); else want(b);
  });
  watch();
  document.addEventListener('rsm:cards', watch);
})();`;

export type PageMeta = {
  title: string;
  description: string;
  /** The page's own address, for sharing. */
  url?: string;
  /** The address search engines should index instead, when it isn't `url` (a filtered list). */
  canonical?: string;
  /** A photo to show when the page is shared. */
  image?: string;
  /** The page's share card on cards.thingelstad.com, in place of a photo (src/web/share.ts). */
  card?: Card;
  /** Which of Map, Signs, Players and About the page is under, or the app's page. */
  here?: 'map' | 'signs' | 'players' | 'about' | 'app';
  /** Quiz's address while Quiz is open: the header links it after Players (Jamie, 2026-11-12). */
  quiz?: string;
  /** Adds Tinylytics' counter. The sign-in page leaves it out: its URL carries the link's token. */
  count?: boolean;
  /**
   * Adds Safari's Smart App Banner for the iPhone app, naming the page's own address as what to
   * open. The sign-in page leaves it out: that page is already the way back into the app.
   */
  banner?: boolean;
  /** Page-only CSS. */
  style?: string;
  /** A small script of the page's own, run after it loads. */
  script?: string;
  /** Feeds of the page's own, for feed readers to find beside the site's (a player's signs). */
  feeds?: { type: string; title: string; href: string }[];
  /** What the page is, for Open Graph: a sign is an article, a player a profile, the rest the website. */
  kind?: 'website' | 'article' | 'profile';
  /** Structured data about the page for search engines (schema.org, as JSON-LD). */
  jsonLd?: Record<string, unknown>;
};

/** JSON-LD as a script's text: `<` is escaped so no string in it can close the script. */
export const jsonLdText = (data: Record<string, unknown>): string => JSON.stringify(data).replace(/</g, '\\u003c');

/** The site's feeds and llms.txt, in every page's head. Non-feed JSON stays out: JSON Feed 1.0 readers take any application/json alternate for a feed. */
const ALTERNATES = [
  { type: 'application/atom+xml', title: 'Road Sign Math', href: '/feed.xml' },
  { type: 'application/feed+json', title: 'Road Sign Math', href: '/feed.json' },
  { type: 'text/markdown', title: 'Road Sign Math for AI tools', href: '/llms.txt' }
];

/** The logo files' address on the site (site.tsx serves them from brand.ts). */
export const brandUrl = (file: string): string => `/brand/${BRAND_VERSION}/${file}`;

/**
 * The identity's primary horizontal logo, the Radical Route mark and the wordmark, as the package
 * supplies it: green and ink on light, all white on dark, following the same `prefers-color-scheme`
 * as the colours above. `height` is in pixels; the width keeps the file's proportions. `alt` is
 * the logo's name where it stands for the site, and empty where the words beside it say it.
 */
export const Lockup: FC<{ height: number; alt: string }> = ({ height, alt }) => (
  <picture class="lockup">
    <source srcset={brandUrl('lockup-horizontal-white.svg')} media="(prefers-color-scheme: dark)" />
    <img
      src={brandUrl('lockup-horizontal-color.svg')}
      alt={alt}
      width={String(Math.round((LOCKUP_SIZE.width * height) / LOCKUP_SIZE.height))}
      height={String(height)}
    />
  </picture>
);

const Phone: FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <rect x="6" y="2" width="12" height="20" rx="3" />
    <path d="M11 18h2" />
  </svg>
);
export { Phone };

/** Apple's own badge (`/app/app-store-badge.svg`), 54 px tall, linking the app on the App Store. */
export const AppStoreBadge: FC<{ from: string }> = ({ from }) => (
  <a class="appstore" href={APP_STORE_URL} data-tinylytics-event="app.store" data-tinylytics-event-value={from}>
    <img
      src="/app/app-store-badge.svg"
      alt="Download on the App Store"
      width={String(Math.round((APP_STORE_BADGE_SIZE.width * 54) / APP_STORE_BADGE_SIZE.height))}
      height="54"
    />
  </a>
);

/** The second way in: early builds through TestFlight, for players who want them first. */
export const BetaLink: FC<{ from: string }> = ({ from }) => (
  <a href={TESTFLIGHT_URL} data-tinylytics-event="beta.join" data-tinylytics-event-value={from}>
    Try the beta
  </a>
);

export const Page: FC<PropsWithChildren<PageMeta>> = ({
  title,
  description,
  url,
  canonical,
  image,
  card,
  here,
  quiz,
  count = true,
  banner = true,
  style = '',
  script,
  feeds = [],
  kind = 'website',
  jsonLd,
  children
}) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title>
      <meta name="description" content={description} />
      <meta name="theme-color" content="#006348" />
      {banner && (
        <meta
          name="apple-itunes-app"
          content={url ? `app-id=${APP_STORE_ID}, app-argument=${url}` : `app-id=${APP_STORE_ID}`}
        />
      )}
      <link rel="icon" href="/favicon.ico" sizes="48x48" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="manifest" href="/site.webmanifest" />
      {(canonical ?? url) && <link rel="canonical" href={canonical ?? url} />}
      <meta property="og:site_name" content="Road Sign Math" />
      <meta property="og:type" content={kind} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      {url && <meta property="og:url" content={url} />}
      {card ? (
        <>
          <meta property="og:image" content={card.url} />
          <meta property="og:image:width" content={String(CARD_WIDTH)} />
          <meta property="og:image:height" content={String(CARD_HEIGHT)} />
          <meta property="og:image:alt" content={card.alt} />
          <meta name="twitter:image" content={card.url} />
          <meta name="twitter:image:alt" content={card.alt} />
        </>
      ) : (
        image && <meta property="og:image" content={image} />
      )}
      <meta name="twitter:card" content={card || image ? 'summary_large_image' : 'summary'} />
      {[...feeds, ...ALTERNATES].map((a) => (
        <link rel="alternate" type={a.type} title={a.title} href={a.href} />
      ))}
      {FOLLOW.map((f) => (
        <link rel="me" href={f.url} />
      ))}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Overpass:wght@400;600;700;800;900&family=Overpass+Mono:wght@400;700&display=swap"
      />
      <style dangerouslySetInnerHTML={{ __html: STYLE + (count ? HEART_STYLE : '') + style }} />
      {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(jsonLd) }} />}
    </head>
    <body>
      <a class="skip" href="#main">
        Skip to content
      </a>
      <header class="top">
        <div class="wrap">
          <a class="brand" href="/">
            <Lockup height={44} alt="Road Sign Math" />
          </a>
          <nav aria-label="Main">
            <a href="/" aria-current={here === 'map' ? 'page' : undefined}>
              Map
            </a>
            <a href="/signs" aria-current={here === 'signs' ? 'page' : undefined}>
              Signs
            </a>
            <a href="/players" aria-current={here === 'players' ? 'page' : undefined}>
              Players
            </a>
            {quiz && (
              <a href={`${quiz}/`} data-tinylytics-event="quiz.open" data-tinylytics-event-value="header">
                Quiz
              </a>
            )}
            <a href="/about" aria-current={here === 'about' ? 'page' : undefined}>
              About
            </a>
          </nav>
          <a
            class="get"
            href="/app"
            aria-current={here === 'app' ? 'page' : undefined}
            data-tinylytics-event="app.get"
            data-tinylytics-event-value="header"
          >
            <Phone />
            Get the app
          </a>
        </div>
      </header>
      {children}
      <footer class="foot">
        <div class="wrap">
          <Lockup height={32} alt="" />
          <p>
            Jamie Thingelstad started Road Sign Math in 2005. Lots of the signs from 2005 to 2014 are on the map with
            today’s, and every one of them is in{' '}
            <a href={ARCHIVE_URL} style="font-weight: 700">
              the archive on Things I’ve built
            </a>
            . Signs and photos are shared under{' '}
            <a href={LICENSE.url} rel="license" style="font-weight: 700">
              {LICENSE.name}
            </a>
            .
          </p>
          <nav aria-label="About">
            <a href="/about">About</a>
            <a href="/privacy">Privacy</a>
            <a href="/rules">House rules</a>
            <a href="/support">Help</a>
            <a href="/data">Feeds and data</a>
          </nav>
          <nav aria-label="Follow">
            {FOLLOW.map((f) => (
              <a href={f.url} rel="me">
                {f.name}
              </a>
            ))}
          </nav>
        </div>
      </footer>
      {script && <script dangerouslySetInnerHTML={{ __html: script }} />}
      {count && <script dangerouslySetInnerHTML={{ __html: HEART_SCRIPT }} />}
      {count && <script defer src={TINYLYTICS_SCRIPT} data-site={TINYLYTICS_SITE} />}
    </body>
  </html>
);

/**
 * A round avatar: the player's profile photo (`photo`, its id) when they set one, or their first
 * letter in their colour. Yellow takes ink, as the design does.
 */
export const Avatar: FC<{ name: string; color?: string; size?: number; photo?: string }> = ({
  name,
  color = '#006348',
  size = 36,
  photo
}) =>
  photo ? (
    <span aria-hidden="true" class="avatar photo" style={`width: ${size}px; height: ${size}px`}>
      <img src={`/p/${photo}/${size > 64 ? 'large' : 'thumb'}.jpg`} alt="" loading="lazy" />
    </span>
  ) : (
    <span
      aria-hidden="true"
      class={color.toUpperCase() === '#F2B300' ? 'avatar ink' : 'avatar'}
      style={`background: ${color}; width: ${size}px; height: ${size}px; font-size: ${Math.round(size * 0.42)}px`}
    >
      {[...(name.trim() || '?')][0].toUpperCase()}
    </span>
  );

/** A way's math on the sign plate, drawn from its LaTeX; the plain text when there is none. */
export const Plate: FC<{ way: { text: string; tex: string | null } }> = ({ way }) => (
  <div class="plate">
    {way.tex === null ? (
      <span>{way.text}</span>
    ) : (
      <span role="img" aria-label={way.text} dangerouslySetInnerHTML={{ __html: mathSvg(way.tex) }} />
    )}
  </div>
);

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const LONG_DAY = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** "Sep 1, 2025" for a YYYY-MM-DD day. */
export const shortDay = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));
/** The day of a moment in US Central, the game's home, as badges count days: an evening is still that day. */
const CENTRAL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' });
export const centralDay = (at: string): string => CENTRAL_DAY.format(new Date(at));

/** "September 1, 2025". */
export const longDay = (day: string): string => LONG_DAY.format(new Date(`${day}T00:00:00Z`));
