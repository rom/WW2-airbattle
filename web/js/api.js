// Server API: configuration, run tokens and high scores. The score POST to
// /api/scores is also what the arcade launcher's bridge watches to know a
// round is over.

async function json(url, opts) {
  const r = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' }, cache: 'no-store' }, opts));
  let body = null;
  try { body = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw new Error((body && body.error) || `HTTP ${r.status}`);
  return body;
}

export const api = {
  config: () => json('/api/config'),
  run: (difficulty, campaign, level = 1) => json('/api/run', { method: 'POST', body: JSON.stringify({ difficulty, campaign, level }) }),
  scores: (difficulty = 'all') => json('/api/scores?difficulty=' + encodeURIComponent(difficulty)),
  submit: (entry) => json('/api/scores', { method: 'POST', body: JSON.stringify(entry) }),
};
