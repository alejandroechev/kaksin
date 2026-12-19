/**
 * The local token the server put in this page (<meta name="kaksin-token">): every
 * call to the sessions and agent APIs, and the WebSocket, carries it. Only a page from
 * this server's origin can read it.
 */
export function localToken(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="kaksin-token"]')?.content ?? "";
}

/** fetch() with the local token. */
export function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-kaksin-token", localToken());
  return fetch(url, { ...init, headers });
}
