export function prefetchBoard(backend) {
  const url = new URL(location.href);
  const [, route, board] = url.pathname.split('/');
  if (!['board','boards','b'].includes(route) || !/^[0-9a-f-]{36}$/i.test(board || '')) return;
  const token = url.searchParams.get('token') ||
    new URLSearchParams(url.hash.slice(1)).get('token') ||
    sessionStorage.getItem('mirro-token');
  if (!token) return;

  const controller = new AbortController();
  const response = fetch(backend + '/api/boards/' + board + '/access?state=1', {
    headers:{authorization:'Bearer ' + token}, signal:controller.signal
  }).catch(() => null);
  window.takeMirroBoardPrefetch = (requestedBoard, requestedToken) => {
    delete window.takeMirroBoardPrefetch;
    if (requestedBoard === board && requestedToken === token) return {response,controller};
    controller.abort();
  };
}
