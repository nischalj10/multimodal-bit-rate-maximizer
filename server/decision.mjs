const symbols = '0123456789';
const digitNames = 'zero one two three four five six seven eight nine'.split(' ');
const criteria = Object.fromEntries(Array.from(symbols,s=>[s,digitNames[Number(s)]]));
const questions = {
  symbol: { type: 'choice', instructions: 'Transcribe the single spoken English numeral. Choose its digit from 0 through 9.', criteria },
  speech: { type: 'choice', instructions: 'Transcribe one spoken English numeral. Select none only if the recording contains no intelligible digit, several digits, or only non-speech sounds.', criteria:{...criteria,none:'There is no single spoken numeral.'} }
};

export const MAX_WAV_BYTES = 44 + 16000 * 2 * 61;
export const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function validWav(bytes) {
  if (bytes.length < 46 || bytes.length > MAX_WAV_BYTES || bytes.length % 2) return false;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57415645 &&
    v.getUint32(12) === 0x666d7420 && v.getUint32(16,true) === 16 &&
    v.getUint16(20,true) === 1 && v.getUint16(22,true) === 1 && v.getUint32(24,true) === 16000 &&
    v.getUint16(34,true) === 16 && v.getUint32(36) === 0x64617461 && v.getUint32(40,true) === bytes.length - 44;
}

export function base64(bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return btoa(chunks.join(''));
}

// Closed-set decisions always have a winner, including for an empty room.
// Veto digital silence and isolated impulses independently of the character guess.
export function signalActivity(bytes) {
  const wave = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameSamples = 160;
  let streak = 0, longest = 0;
  for (let start = 44; start + 2 * frameSamples <= bytes.length; start += 2 * frameSamples) {
    let sum = 0, squares = 0;
    for (let i = 0; i < frameSamples; i++) {
      const s = wave.getInt16(start + i * 2, true);
      sum += s; squares += s * s;
    }
    const variance = squares / frameSamples - (sum / frameSamples) ** 2;
    streak = variance >= 24 ** 2 ? streak + 1 : 0;
    longest = Math.max(longest,streak);
  }
  return { audioActive: longest >= 3, longestActiveMs: longest * 10 };
}

export function readDecision(answers) {
  const distribution = answers?.symbol?.probabilities;
  const probability = p => Number.isFinite(p) && p >= 0 && p <= 1;
  if (!distribution || Object.keys(distribution).length !== symbols.length) throw Error('Expected ten digit probabilities.');
  let symbol = symbols[0];
  for (const s of symbols) {
    if (!probability(distribution[s])) throw Error('Incomplete distribution');
    if (distribution[s] > distribution[symbol]) symbol = s;
  }
  // At equal maxima prefer the API's winner, then the fixed alphabet order.
  const winner = answers.symbol.choice;
  if (typeof winner === 'string' && winner.length === 1 && symbols.includes(winner) && distribution[winner] === distribution[symbol]) symbol = winner;
  const speech = answers.speech?.probabilities;
  if (!speech || !probability(speech.none) || !Array.from(symbols).every(s=>probability(speech[s]))) throw Error('Missing speech decision.');
  const hasSpokenDigit = Array.from(symbols).some(s => speech[s] > speech.none);
  return { symbol, probabilities: Object.fromEntries(Array.from(symbols,s=>[s,distribution[s]])), hasSpokenDigit };
}

export async function voiceAPI(request, env, provider = fetch) {
  const url = new URL(request.url);
  if (url.pathname === '/api/voice/status' && request.method === 'GET') return json({ configured: Boolean(env.GEMINI_API_KEY), symbols });
  if (url.pathname !== '/api/voice/decode' || request.method !== 'POST') return json({ error: 'Unknown voice route.' },404);
  // Open tabs with the retired vocabulary must never grade a 44,100-choice run using ten responses.
  if (url.searchParams.get('vocabulary') !== 'digits') return json({error:'Reload the game to start a spoken-digit run.', retryable:false},409);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'Open the game on its own site.' },403);
  if (!env.GEMINI_API_KEY) return json({ error: 'The decoder needs its server API key.' },503);
  if (request.headers.get('content-type') !== 'audio/wav') return json({ error: 'A WAV clip is required.' },415);
  if (Number(request.headers.get('content-length')) > MAX_WAV_BYTES) return json({ error: 'Clip is too long.' },413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!validWav(bytes)) return json({ error: 'Invalid audio clip.' },400);
  try {
    const upstream = await provider('https://generativelanguage.googleapis.com/v1beta/decisions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ model: 'gemini-decision-1', input: [{ type: 'audio', mime_type: 'audio/wav', data: base64(bytes) }], questions }),
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) {
      const status = upstream.status;
      const reason = status === 429 ? 'Gemini rate limit.' : status === 401 || status === 403 ? 'Gemini rejected the server credentials.' : 'Gemini returned HTTP ' + status + '.';
      return json({ error: reason, retryable: status === 429 || status >= 500 },status === 429 ? 429 : 502);
    }
    return json({ ...readDecision((await upstream.json()).answers), ...signalActivity(bytes) });
  } catch {
    return json({ error: 'Gemini returned no usable decision.', retryable: true },502);
  }
}
