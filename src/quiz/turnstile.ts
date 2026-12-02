// The sign-in form's half of Cloudflare Turnstile (the server's is src/auth/turnstile.ts), for the
// website and Quiz, which draw the same form (`SignInPage` in pages.tsx).
//
// The form always carries `turnstile_reason` as `no-script`: a post with no script running (a
// person without scripts, or a crawler posting the form as drawn) says so, and its button is
// drawn pressable. When the script runs it does what Cloudflare's own guide for a sign-in form
// does (2026-12-02; until then the widget was hidden unless it asked, the button always worked and
// a press waited five seconds for a token: in five days of enforce no form ever posted one, the
// owner's included):
//
// - **The widget is always shown** (`appearance: 'always'`, Cloudflare's default and "the best
//   option for most implementations"), managed, as wide as the form (`size: 'flexible'`), so a
//   person sees it working, asking or failing instead of nothing.
// - **The button follows the widget, not a clock.** It is held (disabled, with `CHECKING` under
//   the widget, or `ASKING` while a checkbox shows) until the widget gives a token, then it is free
//   and a press posts at once. A token that expires holds it again until the widget's own refresh.
// - **A check that can't run is said on the page, before any press** (`.ts-note`): `BLOCKED` when
//   Cloudflare's script didn't load (`script-blocked`: a content blocker or the network), came
//   without its API (`script-empty`) or never arrived (`loading-timeout`); `UNSUPPORTED` when
//   Cloudflare says the browser can't run it; `STUCK` for the codes Cloudflare never retries
//   (`FINAL_CODES`) and a widget that gave nothing in `GIVE_UP_MS` (`solving-timeout`, or the last
//   `error:<code>`; never while a checkbox is showing, which is the person's to answer). What the
//   button does then is the mode's: in `observe`, where nobody is refused, it comes free, the
//   sentence ends with `STILL` and the form posts with the reason; in `enforce` (`data-hold` on
//   the slot) it stays held, since that post would only be refused and lose what was typed. A token
//   that comes later frees it either way.
//
// The post carries the token, or why there is none (`turnstile_reason`, the words above, or
// `no-widget`), how long the button was held from the page being drawn (`turnstile_wait_ms`: the
// time the widget took) and how long the page had been open at the press (`turnstile_page_ms`).
// The server decides; nothing here is trusted. Release Notes' reasons, the same words.
//
// Cloudflare's first error is not the end. The widget retries on its own (`retry: 'auto'`, every
// `RETRY_INTERVAL_MS`), and Cloudflare documents most codes as retryable (600010 among them:
// Release Notes lost a real sign-in to it, posting at once with no token). So an error is only
// remembered, and the button stays held; a token that comes later frees it. The error callback
// returns false, as Cloudflare's retry example does to "let Turnstile handle the retry" (a truthy
// return says the page handled the error itself).

import { TURNSTILE_SCRIPT_URL } from '../auth/turnstile.ts';

/** How often the widget retries after an error (Cloudflare's default is 8 s). */
export const RETRY_INTERVAL_MS = 2000;

/**
 * How long a widget with no token, no final error and no checkbox showing holds the button before
 * the page says it didn't finish. Cloudflare: "typically take only a few seconds"; the one pass
 * this form had seen took 4.3 s, and the five-second wait after a press never once ended in a token.
 */
export const GIVE_UP_MS = 15_000;

/** Under the widget while it works, and while it asks. */
export const CHECKING = 'Checking your browser…';
export const ASKING = 'Check the box above to continue.';
/** Cloudflare's script didn't load, came empty or never arrived. */
export const BLOCKED =
  'Your browser didn’t load the check that confirms you’re not a bot. If you use a content or ad blocker, turn it off for this site and reload the page, or try another browser.';
/** Cloudflare's unsupported-callback. */
export const UNSUPPORTED = 'This browser can’t run the check that confirms you’re not a bot. Try another browser.';
/** A code Cloudflare never retries, or nothing in `GIVE_UP_MS`. */
export const STUCK =
  'The check that confirms you’re not a bot didn’t finish. Reload the page to try again, or try another browser.';
/** Added in observe, where the button comes free anyway. */
export const STILL = ' You can still sign in.';

/**
 * The error codes Cloudflare documents as not retried (Turnstile's client-side error codes): the
 * widget can't recover from them, so they end the wait at once.
 */
export const FINAL_CODES = ['110100', '110110', '110200', '200100', '400020', '400021', '400070'];

/**
 * The page's script for a form drawn with a Turnstile slot (`.ts-slot` with `data-sitekey`,
 * `data-action` and, in enforce, `data-hold`; `.ts-note` for its words; one submit button).
 */
export const TURNSTILE_JS = `(() => {
  const form = document.querySelector('form[data-turnstile]');
  const slot = form && form.querySelector('.ts-slot');
  if (!slot) return;
  const field = (name) => form.querySelector('input[name="' + name + '"]');
  const tokenField = field('turnstile_token'), reasonField = field('turnstile_reason'), waitField = field('turnstile_wait_ms');
  // How long the page had been open at the press: a widget that had a whole minute and still gave no
  // token is a different fault from a press a second after the page came.
  const pageField = field('turnstile_page_ms'), drawn = Date.now();
  const button = form.querySelector('button[type="submit"]'), note = form.querySelector('.ts-note');
  // enforce: a form with no token is refused, so its button stays held.
  const hold = slot.dataset.hold !== undefined;
  const words = ${JSON.stringify({ CHECKING, ASKING, BLOCKED, UNSUPPORTED, STUCK, STILL })};
  const blocked = ['script-blocked', 'script-empty', 'loading-timeout'];
  const finalCodes = ${JSON.stringify(FINAL_CODES)};
  reasonField.value = 'no-widget';
  // final: why there is no token, said on the page. lastError: Cloudflare's newest error, while its
  // own retry may still bring a token; the reason only if the widget gives nothing in time.
  // freed: when the button first came free (a token, or a reason in observe), from the page drawn.
  let token = '', final = '', lastError = '', interactive = false, loaded = false, freed = -1;
  let widget, sending = false, timer = 0;
  const say = (kind, text) => {
    if (!note) return;
    note.dataset.kind = kind;
    note.textContent = text;
    note.hidden = !text;
  };
  // The button follows the widget: free with a token; with a reason, free only in observe.
  const show = () => {
    const free = !!token || (!!final && !hold);
    if (free && freed < 0) freed = Date.now() - drawn;
    if (button) button.disabled = !free;
    slot.dataset.turnstile = blocked.indexOf(final) !== -1 ? 'none' : 'on';
    if (token) return say('', '');
    if (!final) return say('wait', interactive ? words.ASKING : words.CHECKING);
    const why = final === 'unsupported' ? words.UNSUPPORTED : blocked.indexOf(final) !== -1 ? words.BLOCKED : words.STUCK;
    say(hold ? 'stop' : 'wait', hold ? why : why + words.STILL);
  };
  const stop = (reason) => { token = ''; final = reason; show(); };
  // Nothing in GIVE_UP_MS: said, unless a checkbox is showing (then it is asked again later).
  const giveUp = () => {
    timer = 0;
    if (token || final) return;
    if (interactive) return arm();
    stop(lastError || (loaded ? 'solving-timeout' : 'loading-timeout'));
  };
  const disarm = () => { if (timer) clearTimeout(timer); timer = 0; };
  const arm = () => { disarm(); timer = setTimeout(giveUp, ${GIVE_UP_MS}); };
  show();
  arm();
  window.rsmTurnstileLoaded = () => {
    loaded = true;
    const api = window.turnstile;
    if (!api || typeof api.render !== 'function') return stop('script-empty');
    try {
      widget = api.render(slot, {
        sitekey: slot.dataset.sitekey,
        action: slot.dataset.action,
        appearance: 'always',
        size: 'flexible',
        'refresh-expired': 'auto',
        retry: 'auto',
        'retry-interval': ${RETRY_INTERVAL_MS},
        'response-field': false,
        callback: (t) => { token = t; final = ''; lastError = ''; interactive = false; disarm(); show(); },
        'expired-callback': () => { token = ''; show(); arm(); },
        // A checkbox that shows after the clock gave up means the check can go on: the hint
        // follows the widget, and the clock runs again for whatever comes after the checkbox.
        'before-interactive-callback': () => { interactive = true; final = ''; show(); arm(); },
        'after-interactive-callback': () => { interactive = false; show(); if (!token) arm(); },
        'unsupported-callback': () => stop('unsupported'),
        'error-callback': (code) => {
          token = '';
          const clean = String(code || '').replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'unknown';
          lastError = 'error:' + clean;
          interactive = false;
          if (finalCodes.indexOf(clean) !== -1) final = lastError;
          show();
          // The clock stopped when the token came, so a retry that stalls gets a wait of its own.
          // A clock that is running is left alone: errors that keep coming every retry interval
          // must not push the end away for ever.
          if (!final && !timer) arm();
          return false;
        }
      });
    } catch (e) { stop('script-empty'); }
  };
  const script = document.createElement('script');
  script.src = '${TURNSTILE_SCRIPT_URL}?render=explicit&onload=rsmTurnstileLoaded';
  script.async = true;
  script.onerror = () => stop('script-blocked');
  document.head.appendChild(script);
  // Back to this page from the browser's cache, the form is pressable again, but its token is
  // spent: the widget is asked for a new one, and the button is held until it comes.
  if (window.addEventListener) window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    sending = false;
    if (token) {
      token = '';
      try { window.turnstile.reset(widget); } catch (err) {}
      arm();
    }
    show();
  });
  form.addEventListener('submit', (event) => {
    // The form goes by form.submit() below (which fires no submit event), so the browser's own
    // post is always stopped: one press, one post, and none while the button is held (a press of
    // Return, say).
    event.preventDefault();
    if (sending || !(token || (final && !hold))) return;
    sending = true;
    tokenField.value = token;
    waitField.value = String(freed < 0 ? 0 : freed);
    if (pageField) pageField.value = String(Date.now() - drawn);
    reasonField.value = token ? '' : final;
    form.submit();
  });
})();`;

/**
 * The slot keeps the widget's height while the script works, so the form doesn't jump when the
 * widget draws (none without scripts, or once Cloudflare's script is known not to have come), and
 * the held button's look (the site's form styles had none), and the words under the widget: quiet
 * while it works, an error's look when the button is held for good.
 */
export const TURNSTILE_STYLE = `.ts-slot[data-turnstile="on"]{min-height:65px}
form[data-turnstile] .btn[disabled]{background:var(--line);color:var(--soft);cursor:default}
.ts-note{margin:0;font-size:14px;color:var(--soft)}
.ts-note[data-kind="stop"]{padding:12px 14px;border-radius:12px;border:1.5px solid var(--bad);color:var(--bad);font-weight:700}`;
