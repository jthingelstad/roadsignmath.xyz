// One browser's sign-in mark (src/quiz/session.ts), for tests that walk a sign-in: kept from the
// answer that sets it and sent with every later request, as a browser does with a cookie.

import { SIGNIN_COOKIE } from '../../src/quiz/session.ts';

export function browserMark() {
  let mark: string | undefined;
  return {
    /** Adds the mark to the request's cookies. */
    send(headers: Record<string, string>): void {
      if (mark) headers.cookie = headers.cookie ? `${headers.cookie}; ${mark}` : mark;
    },
    /** Keeps the mark an answer sets. */
    keep(res: Response): void {
      const set = res.headers.getSetCookie().findLast((c) => c.startsWith(`${SIGNIN_COOKIE}=`));
      if (set) mark = set.split(';')[0];
    }
  };
}
