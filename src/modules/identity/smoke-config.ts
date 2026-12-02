const validToken = /^[A-Za-z0-9._-]{1,8192}$/;

export function parseIdentitySmokeApiUrl(raw: string | undefined): URL | undefined {
  if (!raw) return undefined;
  const url = URL.parse(raw);
  if (!url || url.username || url.password || /[?#]/.test(url.href)) return undefined;

  // URL parsing normalizes IPv4 literals to dotted decimal before this check.
  const loopback = url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url;
  return undefined;
}

export function validIdentitySmokeTokenPair(first: string, second: string): boolean {
  return first !== second && validToken.test(first) && validToken.test(second);
}

export function identitySmokeEndpoint(baseUrl: URL, path: string): URL {
  const url = new URL(baseUrl.href);
  url.pathname = url.pathname.replace(/\/+$/, '') + path;
  return url;
}
