// The build injects a fixed asset map. API routes never serve environment data.
export function gameServer(voiceAPI, recordingAPI, recordingMCP, assets) {
  return { async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const publicGame = env.PUBLIC_GAME === '1' || !env.BUCKET;
    if (publicGame && (path === '/mcp' || path.startsWith('/api/recordings'))) return new Response('Not found',{status:404});
    if (publicGame && path === '/api/voice/decode' && request.method === 'POST' && env.DECODE_LIMIT) {
      const quota = await env.DECODE_LIMIT.limit({key:request.headers.get('cf-connecting-ip') || 'unknown'});
      if (!quota.success) return Response.json({error:'Too many clips from this network. Retry shortly.',retryable:true},{status:429});
    }
    if (path === '/mcp') return recordingMCP(request,env);
    if (path === '/api/recordings' || path.startsWith('/api/recordings/')) return recordingAPI(request,env);
    if (path.startsWith('/api/')) return voiceAPI(request,env);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null,{status:405});
    const file = assets[path === '/' ? '/index.html' : path];
    if (!file) return new Response('Not found',{status:404});
    const headers = { 'content-type': file.type, 'cache-control':'no-cache', 'x-content-type-options':'nosniff' };
    if (path === '/gridpoint.zip') headers['content-disposition'] = 'attachment; filename="gridpoint.zip"';
    if (request.method === 'HEAD') return new Response(null,{headers});
    let body = file.binary ? Uint8Array.from(atob(file.data),c=>c.charCodeAt(0)) : file.data;
    if (publicGame && (path === '/' || path === '/index.html')) body = body.replace('<body ', '<body data-recordings="device" ');
    return new Response(body,{headers});
  } };
}
