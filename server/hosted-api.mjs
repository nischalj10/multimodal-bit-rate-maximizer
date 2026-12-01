import { recordingIdPattern } from '../dist/recording-file.mjs';

export const hostedOrigin = 'https://science.nisch.al';

export async function hostedGameAPI(request, provider = fetch) {
  const { pathname, search, origin } = new URL(request.url);
  const status = request.method === 'GET' && pathname === '/api/voice/status';
  const archivePrefix = '/api/session-audio/';
  const archive = pathname.startsWith(archivePrefix) && recordingIdPattern.test(pathname.slice(archivePrefix.length));
  if (!status && !(request.method === 'POST' && (pathname === '/api/voice/decode' || archive))) {
    return new Response(null,{status:404});
  }

  const headers = new Headers();
  let body;
  if (!status) {
    if (request.headers.get('origin') !== origin) return new Response(null,{status:403});
    if (request.headers.get('content-type')?.split(';')[0] !== 'audio/wav') return new Response(null,{status:415});
    headers.set('origin',hostedOrigin);
    headers.set('content-type','audio/wav');
    body = await request.arrayBuffer();
  }
  try {
    const upstream = await provider(hostedOrigin + pathname + search, {
      method:request.method, headers, body, redirect:'error', signal:AbortSignal.timeout(20000)
    });
    const replyHeaders = new Headers({'cache-control':'no-store'});
    for (const name of ['content-type','retry-after']) {
      if (upstream.headers.has(name)) replyHeaders.set(name,upstream.headers.get(name));
    }
    return new Response(upstream.body,{status:upstream.status,headers:replyHeaders});
  } catch {
    return Response.json({error:'Cannot reach the hosted game service. Check your connection and retry.',retryable:true},
      {status:502,headers:{'cache-control':'no-store'}});
  }
}
