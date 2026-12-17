// Lista M3U direta no app (sem painel): o usuário cola a URL da
// lista (ex.: http://servidor:8080/get.php?username=X&password=Y
// &type=m3u_plus&output=m3u8 ou qualquer .m3u/.m3u8) e o app baixa,
// lê e separa em TV ao vivo / Filmes / Séries pelas categorias
// (group-title) e pelo tipo de cada link. JS puro, sem dependência
// de React Native, para poder ser testado também fora do app.
//
// Formato devolvido (mesmo formato que as telas já usam no Xtream):
// {
//   live:   { categories: [{category_id, category_name}], streams: [...] },
//   vod:    { categories: [...], streams: [...] },
//   series: { categories: [...], streams: [...] }, // séries agrupadas
//   total:  número de itens da lista
// }
// Cada item tem stream_id único, name, stream_icon (logo), category_id,
// category_name e directUrl (o link pronto para o player). Série tem
// series_id, cover e m3uEpisodes = { temporada: [episódios] }.

export function normalizeM3uUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  // Colado com espaços/quebras no meio (cópia de WhatsApp): junta tudo.
  u = u.replace(/\s+/g, '');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  return u;
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

// Atributos do #EXTINF: tvg-logo="...", group-title="...", etc.
// Aceita aspas duplas, simples ou valor sem aspas.
function parseAttrs(line) {
  const attrs = {};
  const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] || '';
  }
  return attrs;
}

// Nome de exibição: o texto depois da primeira vírgula FORA das aspas
// (o group-title pode conter vírgula dentro das aspas).
function extinfName(line) {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) return line.slice(i + 1).trim();
  }
  return '';
}

const SERIES_GROUP = /(serie|series|temporada|season|novela|anime)/;
const VOD_GROUP = /(filme|movie|vod|cinema|lancamento|4k filmes|filmes)/;
const LIVE_GROUP = /(canal|canais|ao vivo|live|tv |esporte|sport|noticias|aberto|fechado|kids|infantil|musica|radio)/;

// Episódio de série pelo nome: S01E02, 1x02, T01 EP02, Temporada 1 Ep 2.
const EPISODE_RE = /\bS(\d{1,2})\s*E(\d{1,3})\b|\b(\d{1,2})x(\d{2,3})\b|\bT(\d{1,2})\s*EP?\s*(\d{1,3})\b/i;

export function episodeInfo(name) {
  const m = String(name || '').match(EPISODE_RE);
  if (!m) return null;
  const season = Number(m[1] || m[3] || m[5] || 1);
  const episode = Number(m[2] || m[4] || m[6] || 1);
  // Nome da série: tira o marcador do episódio e o que vem depois dele
  // (ex.: "Dark S01E02 - Mentiras" -> "Dark").
  let base = String(name).slice(0, m.index).trim();
  base = base.replace(/[\s\-–—:|]+$/, '').trim();
  if (!base) base = String(name).trim();
  return { season, episode, seriesName: base };
}

function urlPath(url) {
  // Sem new URL() por item (lista grande = dezenas de milhares):
  // corta query/fragmento na mão, que é o que importa aqui.
  let u = String(url || '').toLowerCase();
  const q = u.search(/[?#]/);
  if (q >= 0) u = u.slice(0, q);
  return u;
}

function extOf(url) {
  const p = urlPath(url);
  const m = p.match(/\.([a-z0-9]{2,4})$/);
  return m ? m[1] : '';
}

// Decide a seção de um item: live | vod | series.
// Ordem: caminho do link Xtream (/live/ /movie/ /series/) manda;
// depois episódio no nome; depois nome da categoria; por último a
// extensão do arquivo (mp4/mkv = filme; m3u8/ts/sem extensão = ao vivo).
export function classifyItem(name, group, url) {
  const p = urlPath(url);
  if (p.includes('/movie/')) return 'vod';
  if (p.includes('/series/')) return 'series';
  if (p.includes('/live/')) return 'live';
  const g = norm(group);
  const ext = extOf(url);
  // Link de transmissão (.m3u8/.ts) é canal ao vivo mesmo se a
  // categoria se chama "Movies"/"Anime" — só vira série se o nome
  // traz episódio E a categoria é de séries.
  if (ext === 'm3u8' || ext === 'ts') {
    if (episodeInfo(name) && g && SERIES_GROUP.test(g)) return 'series';
    return 'live';
  }
  if (episodeInfo(name)) return 'series';
  if (g && SERIES_GROUP.test(g)) return 'series';
  if (g && VOD_GROUP.test(g) && !LIVE_GROUP.test(g)) return 'vod';
  if (['mp4', 'mkv', 'avi', 'mov', 'wmv', 'mpg', 'mpeg'].includes(ext)) return 'vod';
  return 'live';
}

// Id estável e curto a partir do link (favoritos sobrevivem a recarregar
// a mesma lista). Colisões são resolvidas com sufixo no parse.
function hashId(str) {
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + c) >>> 0;
    h2 = ((h2 << 5) + h2 + c) >>> 0;
  }
  return 'm3u' + h1.toString(36) + h2.toString(36);
}

export function parseM3U(text) {
  const sections = {
    live: { categories: [], streams: [] },
    vod: { categories: [], streams: [] },
    series: { categories: [], streams: [] },
  };
  const catByKey = { live: new Map(), vod: new Map(), series: new Map() };
  const seriesByKey = new Map();
  const usedIds = new Set();
  let total = 0;

  const catCache = { live: new Map(), vod: new Map(), series: new Map() };
  function categoryFor(section, groupName) {
    const cached = catCache[section].get(groupName || '');
    if (cached) return cached;
    // group-title pode trazer várias categorias separadas por ";"
    // (ex.: "Entertainment;Movies") — vale a primeira.
    const name = (groupName || '').split(';')[0].trim() || 'Sem categoria';
    const key = norm(name);
    let cat = catByKey[section].get(key);
    if (!cat) {
      cat = {
        category_id: section + '-' + (catByKey[section].size + 1),
        category_name: name,
      };
      catByKey[section].set(key, cat);
      sections[section].categories.push(cat);
    }
    catCache[section].set(groupName || '', cat);
    return cat;
  }

  function uniqueId(url) {
    const base = hashId(url);
    let id = base;
    let n = 2;
    while (usedIds.has(id)) {
      id = base + '-' + n;
      n += 1;
    }
    usedIds.add(id);
    return id;
  }

  const lines = String(text || '').split(/\r?\n/);
  let pending = null; // { name, logo, group }
  let currentGroup = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attrs = parseAttrs(line);
      pending = {
        name: extinfName(line) || attrs['tvg-name'] || 'Sem nome',
        logo: attrs['tvg-logo'] || '',
        group: attrs['group-title'] || currentGroup || '',
      };
      continue;
    }
    if (line.startsWith('#EXTGRP:')) {
      currentGroup = line.slice('#EXTGRP:'.length).trim();
      continue;
    }
    if (line.startsWith('#')) continue;

    // Linha de link do item anterior (ou link solto, sem #EXTINF).
    const url = line;
    if (!/^https?:\/\//i.test(url) && !/^rtmp/i.test(url)) {
      pending = null;
      continue;
    }
    const meta = pending || { name: 'Sem nome', logo: '', group: currentGroup || '' };
    pending = null;
    total += 1;

    const section = classifyItem(meta.name, meta.group, url);
    const cat = categoryFor(section, meta.group);
    const ext = extOf(url);

    if (section === 'series') {
      const ep = episodeInfo(meta.name);
      const seriesName = ep ? ep.seriesName : meta.name;
      const season = ep ? ep.season : 1;
      const epNum = ep ? ep.episode : null;
      const key = norm(seriesName) + '|' + cat.category_id;
      let serie = seriesByKey.get(key);
      if (!serie) {
        serie = {
          series_id: uniqueId('series:' + key),
          stream_id: null,
          name: seriesName,
          cover: meta.logo || '',
          stream_icon: meta.logo || '',
          category_id: cat.category_id,
          category_name: cat.category_name,
          m3uEpisodes: {},
          _epCount: 0,
        };
        serie.stream_id = serie.series_id;
        seriesByKey.set(key, serie);
        sections.series.streams.push(serie);
      }
      if (!serie.cover && meta.logo) {
        serie.cover = meta.logo;
        serie.stream_icon = meta.logo;
      }
      serie._epCount += 1;
      const seasonKey = String(season);
      if (!serie.m3uEpisodes[seasonKey]) serie.m3uEpisodes[seasonKey] = [];
      serie.m3uEpisodes[seasonKey].push({
        id: uniqueId(url),
        title: meta.name,
        episode_num: epNum != null ? epNum : serie.m3uEpisodes[seasonKey].length + 1,
        container_extension: ext || 'mp4',
        directUrl: url,
      });
      continue;
    }

    sections[section].streams.push({
      stream_id: uniqueId(url),
      name: meta.name,
      stream_icon: meta.logo || '',
      category_id: cat.category_id,
      category_name: cat.category_name,
      container_extension: ext || (section === 'vod' ? 'mp4' : 'm3u8'),
      directUrl: url,
    });
  }

  // Episódios em ordem dentro de cada temporada.
  sections.series.streams.forEach((s) => {
    Object.keys(s.m3uEpisodes).forEach((season) => {
      s.m3uEpisodes[season].sort((a, b) => a.episode_num - b.episode_num);
    });
    delete s._epCount;
  });

  return { ...sections, total };
}

// Baixa e lê a lista. Erros em pt-BR, prontos para a tela de login.
export async function fetchM3uPlaylist(rawUrl, timeoutMs = 60000) {
  const url = normalizeM3uUrl(rawUrl);
  if (!url) throw new Error('Cole a URL da lista M3U.');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: '*/*' },
    });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('Tempo esgotado ao baixar a lista — confira a URL e a internet.');
    }
    throw new Error('Não deu para baixar a lista — confira a URL e a internet.');
  } finally {
    clearTimeout(t);
  }
  if (!res.ok) {
    throw new Error(
      'A lista não respondeu (HTTP ' + res.status + ') — confira a URL, usuário e senha da lista.'
    );
  }
  const text = await res.text();
  if (!/#EXTM3U|#EXTINF/i.test(text.slice(0, 4096))) {
    throw new Error('Esse link não é uma lista M3U válida. Cole o link completo da lista.');
  }
  const parsed = parseM3U(text);
  if (!parsed.total) {
    throw new Error('A lista veio vazia — confira se o link está certo e ativo.');
  }
  parsed.rawText = text; // p/ guardar em cache no aparelho
  return parsed;
}

// Lê a lista guardada em cache no aparelho (sem baixar de novo).
export function parseCachedM3u(text) {
  if (!text || !/#EXTM3U|#EXTINF/i.test(text.slice(0, 4096))) return null;
  const parsed = parseM3U(text);
  return parsed.total ? parsed : null;
}
