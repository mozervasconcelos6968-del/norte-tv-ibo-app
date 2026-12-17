// Lista M3U direta no app (sem painel): o usuário cola a URL da
// lista (ex.: http://servidor:8080/get.php?username=X&password=Y
// &type=m3u_plus&output=m3u8 ou qualquer .m3u/.m3u8) e o app baixa,
// lê e separa em TV ao vivo / Filmes / Séries pelas categorias
// (group-title) e pelo tipo de cada link. JS puro, sem dependência
// de React Native, para poder ser testado também fora do app.
//
// v1.1.2 — lista grande de verdade (100 mil+ itens):
//  - atributos lidos com indexOf (a regex em toda linha era ~30%
//    do tempo de leitura);
//  - classificação da categoria calculada 1x por categoria, não
//    1x por item;
//  - leitura em pedaços (parseM3UAsync) cedendo a tela entre eles,
//    com progresso — o app não congela mais carregando;
//  - cache compacto em JSON (serialize/revive): abrir de novo NÃO
//    relê o texto cru da lista; JSON.parse nativo + remontagem é
//    ~10x mais rápido que parsear o M3U de novo.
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

// Atributo do #EXTINF pelo caminho rápido: procura key="valor" com
// indexOf (nativo). Só cai para a regex completa quando o atributo
// não está nesse formato (aspas simples / sem aspas — raro).
function fastAttr(line, key) {
  const needle = key + '="';
  const i = line.indexOf(needle);
  if (i < 0) return null;
  const start = i + needle.length;
  const end = line.indexOf('"', start);
  if (end < 0) return null;
  return line.slice(start, end);
}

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
// (o group-title pode conter vírgula dentro das aspas). Pula os
// valores entre aspas com indexOf em vez de andar letra a letra.
function extinfName(line) {
  let i = 0;
  for (;;) {
    const q = line.indexOf('"', i);
    const c = line.indexOf(',', i);
    if (c < 0) return '';
    if (q < 0 || c < q) return line.slice(c + 1).trim();
    const q2 = line.indexOf('"', q + 1);
    if (q2 < 0) return '';
    i = q2 + 1;
  }
}

const SERIES_GROUP = /(serie|series|temporada|season|novela|anime)/;
const VOD_GROUP = /(filme|movie|vod|cinema|lancamento|4k filmes|filmes)/;
const LIVE_GROUP = /(canal|canais|ao vivo|live|tv |esporte|sport|noticias|aberto|fechado|kids|infantil|musica|radio)/;

// O que a categoria sugere, calculado 1x por nome de categoria
// (lista grande tem 100 mil itens mas só algumas centenas de
// categorias — normalizar/testar regex por item era desperdício).
const groupInfoCache = new Map();
function groupInfo(group) {
  const key = group || '';
  let info = groupInfoCache.get(key);
  if (!info) {
    const g = norm(key);
    info = {
      isSeries: !!g && SERIES_GROUP.test(g),
      isVod: !!g && VOD_GROUP.test(g) && !LIVE_GROUP.test(g),
    };
    if (groupInfoCache.size > 4000) groupInfoCache.clear();
    groupInfoCache.set(key, info);
  }
  return info;
}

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

function extOf(url) {
  // Sem new URL() nem lowercase do link inteiro por item: olha só o
  // rabo do caminho (antes de ? ou #).
  let end = url.length;
  const q = url.indexOf('?');
  if (q >= 0 && q < end) end = q;
  const h = url.indexOf('#');
  if (h >= 0 && h < end) end = h;
  const dot = url.lastIndexOf('.', end - 1);
  if (dot < 0 || end - dot > 5 || end - dot < 3) return '';
  const ext = url.slice(dot + 1, end).toLowerCase();
  return /^[a-z0-9]+$/.test(ext) ? ext : '';
}

const VOD_EXTS = { mp4: 1, mkv: 1, avi: 1, mov: 1, wmv: 1, mpg: 1, mpeg: 1 };

// Decide a seção de um item: live | vod | series.
// Ordem: caminho do link Xtream (/live/ /movie/ /series/) manda;
// depois episódio no nome; depois nome da categoria; por último a
// extensão do arquivo (mp4/mkv = filme; m3u8/ts/sem extensão = ao vivo).
export function classifyItem(name, group, url, extPre) {
  const p = url.toLowerCase();
  if (p.includes('/movie/')) return 'vod';
  if (p.includes('/series/')) return 'series';
  if (p.includes('/live/')) return 'live';
  const info = groupInfo(group);
  const ext = extPre != null ? extPre : extOf(url);
  // Link de transmissão (.m3u8/.ts) é canal ao vivo mesmo se a
  // categoria se chama "Movies"/"Anime" — só vira série se o nome
  // traz episódio E a categoria é de séries.
  if (ext === 'm3u8' || ext === 'ts') {
    if (info.isSeries && episodeInfo(name)) return 'series';
    return 'live';
  }
  if (episodeInfo(name)) return 'series';
  if (info.isSeries) return 'series';
  if (info.isVod) return 'vod';
  if (VOD_EXTS[ext]) return 'vod';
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

// Leitor incremental: processa um pedaço de linhas por vez para a
// versão async poder ceder a tela entre os pedaços.
function createParser() {
  const sections = {
    live: { categories: [], streams: [] },
    vod: { categories: [], streams: [] },
    series: { categories: [], streams: [] },
  };
  const catByKey = { live: new Map(), vod: new Map(), series: new Map() };
  const catCache = { live: new Map(), vod: new Map(), series: new Map() };
  const seriesByKey = new Map();
  const seriesNormCache = new Map();
  const usedIds = new Set();
  let total = 0;
  let pending = null; // { name, logo, group }
  let currentGroup = '';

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

  function processLines(lines, from, to) {
    for (let i = from; i < to; i++) {
      const raw = lines[i];
      if (!raw) continue;
      const line = raw.charCodeAt(0) === 32 || raw.charCodeAt(raw.length - 1) === 32
        ? raw.trim()
        : raw;
      if (!line) continue;
      if (line.startsWith('#EXTINF')) {
        let logo = fastAttr(line, 'tvg-logo');
        let group = fastAttr(line, 'group-title');
        let tvgName = null;
        if (logo === null || group === null) {
          const attrs = parseAttrs(line);
          if (logo === null) logo = attrs['tvg-logo'] || '';
          if (group === null) group = attrs['group-title'] || '';
          tvgName = attrs['tvg-name'] || '';
        }
        pending = {
          name: extinfName(line) || tvgName || fastAttr(line, 'tvg-name') || 'Sem nome',
          logo: logo || '',
          group: group || currentGroup || '',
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

      const ext = extOf(url);
      const section = classifyItem(meta.name, meta.group, url, ext);
      const cat = categoryFor(section, meta.group);

      if (section === 'series') {
        const ep = episodeInfo(meta.name);
        const seriesName = ep ? ep.seriesName : meta.name;
        const season = ep ? ep.season : 1;
        const epNum = ep ? ep.episode : null;
        let normName = seriesNormCache.get(seriesName);
        if (normName === undefined) {
          normName = norm(seriesName);
          seriesNormCache.set(seriesName, normName);
        }
        const key = normName + '|' + cat.category_id;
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
          };
          serie.stream_id = serie.series_id;
          seriesByKey.set(key, serie);
          sections.series.streams.push(serie);
        }
        if (!serie.cover && meta.logo) {
          serie.cover = meta.logo;
          serie.stream_icon = meta.logo;
        }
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
  }

  function finish() {
    // Episódios em ordem dentro de cada temporada.
    sections.series.streams.forEach((s) => {
      Object.keys(s.m3uEpisodes).forEach((season) => {
        s.m3uEpisodes[season].sort((a, b) => a.episode_num - b.episode_num);
      });
    });
    return { ...sections, total };
  }

  return { processLines, finish };
}

export function parseM3U(text) {
  const lines = String(text || '').split(/\r?\n/);
  const parser = createParser();
  parser.processLines(lines, 0, lines.length);
  return parser.finish();
}

// Leitura em pedaços: processa ~12ms de linhas, cede a tela
// (setTimeout 0) e avisa o progresso (0-100). Lista de 120 mil
// itens deixa de congelar o app por segundos seguidos.
export async function parseM3UAsync(text, onProgress) {
  const lines = String(text || '').split(/\r?\n/);
  const parser = createParser();
  const totalLines = lines.length;
  let i = 0;
  let lastPct = -1;
  while (i < totalLines) {
    const start = Date.now();
    // Pelo menos 2000 linhas por pedaço; para quando passar de ~12ms.
    let to = Math.min(totalLines, i + 2000);
    parser.processLines(lines, i, to);
    i = to;
    while (i < totalLines && Date.now() - start < 12) {
      to = Math.min(totalLines, i + 2000);
      parser.processLines(lines, i, to);
      i = to;
    }
    if (onProgress) {
      const pct = Math.floor((i / totalLines) * 100);
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress(pct);
      }
    }
    if (i < totalLines) {
      // Cede a tela: o spinner/progresso desenha e o toque responde.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (onProgress) onProgress(100);
  return parser.finish();
}

// ---- Cache compacto (v2) ----
// Guarda só o essencial em tuplas JSON: abrir o app de novo vira
// JSON.parse nativo + remontagem, sem reler/parsear o M3U cru
// (que numa lista grande tem 30 MB+ e custava segundos no celular).
export function serializeM3uCache(parsed) {
  const packItems = (streams) =>
    streams.map((it) => [
      it.stream_id,
      it.name,
      it.stream_icon || '',
      it.category_id,
      it.container_extension || '',
      it.directUrl,
    ]);
  const packCats = (cats) => cats.map((c) => [c.category_id, c.category_name]);
  const data = {
    v: 2,
    total: parsed.total,
    live: { c: packCats(parsed.live.categories), i: packItems(parsed.live.streams) },
    vod: { c: packCats(parsed.vod.categories), i: packItems(parsed.vod.streams) },
    series: {
      c: packCats(parsed.series.categories),
      i: parsed.series.streams.map((s) => [
        s.series_id,
        s.name,
        s.cover || s.stream_icon || '',
        s.category_id,
        Object.keys(s.m3uEpisodes || {}).map((season) => [
          season,
          (s.m3uEpisodes[season] || []).map((ep) => [
            ep.id,
            ep.title,
            ep.episode_num,
            ep.container_extension || '',
            ep.directUrl,
          ]),
        ]),
      ]),
    },
  };
  return JSON.stringify(data);
}

export function reviveM3uCache(jsonText) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (e) {
    return null;
  }
  if (!data || data.v !== 2 || !data.live || !data.vod || !data.series) return null;
  const reviveSection = (sec) => {
    const categories = (sec.c || []).map((c) => ({
      category_id: c[0],
      category_name: c[1],
    }));
    const catName = new Map(categories.map((c) => [String(c.category_id), c.category_name]));
    const streams = (sec.i || []).map((t) => ({
      stream_id: t[0],
      name: t[1],
      stream_icon: t[2] || '',
      category_id: t[3],
      category_name: catName.get(String(t[3])) || '',
      container_extension: t[4] || '',
      directUrl: t[5],
    }));
    return { categories, streams };
  };
  const live = reviveSection(data.live);
  const vod = reviveSection(data.vod);
  const seriesCats = (data.series.c || []).map((c) => ({
    category_id: c[0],
    category_name: c[1],
  }));
  const seriesCatName = new Map(
    seriesCats.map((c) => [String(c.category_id), c.category_name])
  );
  const seriesStreams = (data.series.i || []).map((t) => {
    const m3uEpisodes = {};
    (t[4] || []).forEach((seasonPair) => {
      m3uEpisodes[seasonPair[0]] = (seasonPair[1] || []).map((ep) => ({
        id: ep[0],
        title: ep[1],
        episode_num: ep[2],
        container_extension: ep[3] || 'mp4',
        directUrl: ep[4],
      }));
    });
    return {
      series_id: t[0],
      stream_id: t[0],
      name: t[1],
      cover: t[2] || '',
      stream_icon: t[2] || '',
      category_id: t[3],
      category_name: seriesCatName.get(String(t[3])) || '',
      m3uEpisodes,
    };
  });
  const parsed = {
    live,
    vod,
    series: { categories: seriesCats, streams: seriesStreams },
    total: data.total || 0,
  };
  return parsed.total ? parsed : null;
}

// Baixa e lê a lista (em pedaços, com progresso). Erros em pt-BR,
// prontos para a tela de login.
export async function fetchM3uPlaylist(rawUrl, timeoutMs = 90000, onProgress) {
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
  const parsed = await parseM3UAsync(text, onProgress);
  if (!parsed.total) {
    throw new Error('A lista veio vazia — confira se o link está certo e ativo.');
  }
  return parsed;
}

// Lê a lista guardada no cache antigo (texto cru, v1.1.1) — só para
// migrar uma vez para o cache compacto v2.
export async function parseCachedM3uAsync(text, onProgress) {
  if (!text || !/#EXTM3U|#EXTINF/i.test(text.slice(0, 4096))) return null;
  const parsed = await parseM3UAsync(text, onProgress);
  return parsed.total ? parsed : null;
}
