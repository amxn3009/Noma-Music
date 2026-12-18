import { CFP_ALLOWED_PATHS } from './constants';
import { getCookieKeyValue } from './utils';
import { getTemplate } from './template';

export async function onRequest(context: {
  request: Request;
  next: () => Promise<Response>;
  env: { CFP_PASSWORD?: string };
}): Promise<Response> {
  const { request, next, env } = context;
  const url = new URL(request.url);
  const { pathname, searchParams } = url;
  const { error } = Object.fromEntries(searchParams);
  // Keep query (e.g. ?song=gameId:trackId) so deep links survive the password gate
  const redirectPath = pathname + (url.search || "");
  const cookie = request.headers.get('cookie') || '';
  const cookieKeyValue = await getCookieKeyValue(env.CFP_PASSWORD);

  const isAllowedPath = CFP_ALLOWED_PATHS.some(
    (p) => pathname === p || pathname.startsWith(p)
  );

  if (
    cookie.includes(cookieKeyValue) ||
    (request.method == "POST" && pathname === "/cfp_login") ||
    isAllowedPath ||
    !env.CFP_PASSWORD
  ) {
    return await next();
  } else {
    return new Response(getTemplate({ redirectPath, withError: error === '1' }), {
      headers: {
        'content-type': 'text/html',
        'cache-control': 'no-cache'
      }
    });
  }
}