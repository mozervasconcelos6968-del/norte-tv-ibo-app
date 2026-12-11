// Cliente da API Xtream Codes (player_api.php) — JS puro, sem dependência
// de React Native, para poder ser testado também fora do app.
// Nenhuma credencial fica fixa aqui: tudo vem da tela de login do usuário.

export function normalizeDns(raw) {
  let d = String(raw || '').trim();
  if (!d) return '';
  if (!/^https?:\/\//i.test(d)) d = 'http://' + d;
  return d.replace(/\/+$/, '');
}

function buildUrl(dns, username, password, action) {
  const u = new URL(normalizeDns(dns) + '/player_api.php');
  u.searchParams.set('username', username);
  u.searchParams.set('password', password);
  if (action) u.searchParams.set('action', action);
  return u.toString();
}

async function getJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const txt = await res.text();
    try {
      return JSON.parse(txt);
    } catch (e) {
      throw new Error('Resposta inválida do painel');
    }
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Tempo esgotado — confira o DNS');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// Autentica no painel. Retorna { user_info, server_info }.
// Lança erro se usuário/senha estiverem errados ou o painel não responder.
export async function login(dns, username, password) {
  const data = await getJson(buildUrl(dns, username, password, null));
  const ui = data && data.user_info;
  if (!ui || ui.auth !== 1) {
    throw new Error('Login ou senha inválidos (ou conta expirada)');
  }
  return data;
}

export async function getLiveCategories(dns, username, password) {
  const data = await getJson(buildUrl(dns, username, password, 'get_live_categories'));
  return Array.isArray(data) ? data : [];
}

export async function getLiveStreams(dns, username, password, categoryId) {
  let url = buildUrl(dns, username, password, 'get_live_streams');
  if (categoryId) url += '&category_id=' + encodeURIComponent(categoryId);
  const data = await getJson(url);
  return Array.isArray(data) ? data : [];
}

export async function getVodCategories(dns, username, password) {
  const data = await getJson(buildUrl(dns, username, password, 'get_vod_categories'));
  return Array.isArray(data) ? data : [];
}

export async function getVodStreams(dns, username, password, categoryId) {
  let url = buildUrl(dns, username, password, 'get_vod_streams');
  if (categoryId) url += '&category_id=' + encodeURIComponent(categoryId);
  const data = await getJson(url);
  return Array.isArray(data) ? data : [];
}

export async function getSeriesCategories(dns, username, password) {
  const data = await getJson(buildUrl(dns, username, password, 'get_series_categories'));
  return Array.isArray(data) ? data : [];
}

export async function getSeries(dns, username, password, categoryId) {
  let url = buildUrl(dns, username, password, 'get_series');
  if (categoryId) url += '&category_id=' + encodeURIComponent(categoryId);
  const data = await getJson(url);
  return Array.isArray(data) ? data : [];
}

export async function getSeriesInfo(dns, username, password, seriesId) {
  const data = await getJson(
    buildUrl(dns, username, password, 'get_series_info') +
      '&series_id=' +
      encodeURIComponent(seriesId)
  );
  return data || {};
}

// URLs de reprodução (o painel gera o stream a partir delas).
export function liveStreamUrl(dns, username, password, streamId, useTs = false) {
  const base = normalizeDns(dns);
  return useTs
    ? `${base}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${streamId}.ts`
    : `${base}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${streamId}.m3u8`;
}

export function vodStreamUrl(dns, username, password, streamId, ext = 'mp4') {
  const base = normalizeDns(dns);
  return `${base}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${streamId}.${ext || 'mp4'}`;
}

export function seriesEpisodeUrl(dns, username, password, episodeId, ext = 'mp4') {
  const base = normalizeDns(dns);
  return `${base}/series/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${episodeId}.${ext || 'mp4'}`;
}
