// Top 10 da semana (TMDB) para o carrossel da tela inicial — JS puro,
// sem dependência de React Native.
//
// A chave gratuita do usuário vem de process.env.EXPO_PUBLIC_TMDB_API_KEY
// (injetada no build pelo workflow do GitHub Actions, a partir do secret
// do repositório). Sem a chave, fetchTop10 devolve [] e a área do
// banner some — nada quebra.
//
// O Top 10 é combinado: 5 filmes + 5 séries do trending da semana,
// intercalados (filme, série, filme, série...). Cada item já vem
// normalizado para o carrossel: título, sinopse, nota, ano, poster e
// backdrop (imagem larga do TMDB, ideal para o banner).

const TMDB_API_KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY || '';
const TMDB_IMG = 'https://image.tmdb.org/t/p/w780';
const TMDB_POSTER = 'https://image.tmdb.org/t/p/w342';

export function tmdbConfigured() {
  return Boolean(TMDB_API_KEY);
}

async function fetchJSON(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('TMDB HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function norm(item, mediaType) {
  const title = item.title || item.name || '';
  const date = item.release_date || item.first_air_date || '';
  return {
    id: String(mediaType) + '-' + String(item.id),
    mediaType,
    title,
    overview: item.overview || '',
    rating: typeof item.vote_average === 'number' ? item.vote_average : null,
    year: date ? String(date).slice(0, 4) : '',
    backdrop: item.backdrop_path ? TMDB_IMG + item.backdrop_path : '',
    poster: item.poster_path ? TMDB_POSTER + item.poster_path : '',
  };
}

// Devolve o Top 10 combinado (até 10 itens com imagem) ou [] em
// qualquer falha — o chamador usa o banner do painel como fallback.
export async function fetchTop10() {
  if (!TMDB_API_KEY) return [];
  try {
    const [movies, series] = await Promise.all([
      fetchJSON(
        `https://api.themoviedb.org/3/trending/movie/week?api_key=${TMDB_API_KEY}&language=pt-BR&page=1`
      ),
      fetchJSON(
        `https://api.themoviedb.org/3/trending/tv/week?api_key=${TMDB_API_KEY}&language=pt-BR&page=1`
      ),
    ]);
    const m = (movies.results || []).slice(0, 5).map((it) => norm(it, 'movie'));
    const s = (series.results || []).slice(0, 5).map((it) => norm(it, 'tv'));
    const out = [];
    for (let i = 0; i < 5; i++) {
      if (m[i]) out.push(m[i]);
      if (s[i]) out.push(s[i]);
    }
    return out.filter((it) => it.title && (it.backdrop || it.poster));
  } catch (e) {
    return [];
  }
}
