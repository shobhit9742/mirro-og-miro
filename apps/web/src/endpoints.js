const backend = import.meta.env.VITE_BACKEND_ORIGIN || '';

export const apiOrigin = backend;

export function boardSocketUrl(board) {
  const url = new URL('/sync/' + board, backend || window.location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
