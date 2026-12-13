// Configurações do app (qualidade, formato, legenda) — lógica pura,
// testável fora do React Native. A tela salva a escolha no aparelho
// (AsyncStorage) e o player aplica de verdade:
// - qualidade: buffer do expo-video (bufferOptions);
// - formato: contentFit do VideoView (contain/cover/fill);
// - legenda: faixa de legenda do player (subtitleTrack), quando o
//   canal/filme oferece legenda embutida.
export const QUALITY_OPTIONS = [
  { id: 'auto', label: 'Automática', hint: 'O app ajusta sozinho (recomendado)' },
  { id: 'alta', label: 'Alta', hint: 'Buffer maior: menos travamento em internet boa' },
  { id: 'media', label: 'Média', hint: 'Equilíbrio entre abrir rápido e não travar' },
  { id: 'baixa', label: 'Baixa / economia', hint: 'Buffer menor: abre mais rápido em internet fraca' },
];
export const ASPECT_OPTIONS = [
  { id: 'contain', label: 'Ajustar à tela', hint: 'Sem cortar nada (pode ter faixa preta)' },
  { id: 'cover', label: 'Preencher a tela', hint: 'Sem faixa preta, cortando um pouco das bordas' },
  { id: 'fill', label: 'Esticar', hint: 'Ocupa a tela toda, pode deformar a imagem' },
];
export const SUBTITLE_OPTIONS = [
  { id: 'off', label: 'Desligada', hint: 'Não mostrar legenda' },
  { id: 'pt', label: 'Português', hint: 'Legenda em português quando o vídeo oferece' },
  { id: 'on', label: 'Ligada', hint: 'Primeira legenda disponível no vídeo' },
];
export const DEFAULT_SETTINGS = { quality: 'auto', aspect: 'contain', subtitles: 'off' };

function validId(options, value, fallback) {
  return options.some((o) => o.id === value) ? value : fallback;
}
export function normalizeSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    quality: validId(QUALITY_OPTIONS, r.quality, DEFAULT_SETTINGS.quality),
    aspect: validId(ASPECT_OPTIONS, r.aspect, DEFAULT_SETTINGS.aspect),
    subtitles: validId(SUBTITLE_OPTIONS, r.subtitles, DEFAULT_SETTINGS.subtitles),
  };
}
// Buffer real do player por qualidade escolhida.
export function bufferOptionsForQuality(quality) {
  switch (quality) {
    case 'alta':
      return { preferredForwardBufferDuration: 60, minBufferForPlayback: 5, maxBufferBytes: 0, prioritizeTimeOverSizeThreshold: true };
    case 'media':
      return { preferredForwardBufferDuration: 30, minBufferForPlayback: 3, maxBufferBytes: 0, prioritizeTimeOverSizeThreshold: true };
    case 'baixa':
      return { preferredForwardBufferDuration: 10, minBufferForPlayback: 1, maxBufferBytes: 8 * 1024 * 1024, prioritizeTimeOverSizeThreshold: false };
    default:
      return { preferredForwardBufferDuration: 20, minBufferForPlayback: 2, maxBufferBytes: 0, prioritizeTimeOverSizeThreshold: false };
  }
}
// Escolhe a faixa de legenda conforme a preferência. Devolve null
// quando desligada ou quando o vídeo não oferece a legenda pedida.
export function pickSubtitleTrack(tracks, preference) {
  const list = Array.isArray(tracks) ? tracks.filter(Boolean) : [];
  if (!list.length || preference === 'off') return null;
  if (preference === 'pt') {
    return (
      list.find((t) => /^pt/i.test(String(t.language || ''))) ||
      list.find((t) => /portugu/i.test(String(t.label || ''))) ||
      null
    );
  }
  return list[0];
}
export function formatMbps(mbps) {
  if (!Number.isFinite(mbps) || mbps <= 0) return '—';
  return (mbps >= 10 ? mbps.toFixed(0) : mbps.toFixed(1)).replace('.', ',') + ' Mbps';
}
export function speedVerdict(mbps) {
  if (!Number.isFinite(mbps) || mbps <= 0) return 'Não deu para medir. Confira a internet e tente de novo.';
  if (mbps >= 25) return 'Internet ótima para canais em HD/Full HD.';
  if (mbps >= 10) return 'Internet boa para a maioria dos canais.';
  if (mbps >= 5) return 'Internet apertada: prefira qualidade Média ou Baixa.';
  return 'Internet fraca: use qualidade Baixa / economia.';
}
// Teste de velocidade: baixa um arquivo de teste (Cloudflare) e mede
// o tempo. Nenhum dado do usuário é enviado. fetchImpl é injetável
// para teste fora do app.
export async function measureDownloadSpeed(fetchImpl, bytes) {
  const doFetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!doFetch) throw new Error('Sem conexão para testar.');
  const size = bytes || 5000000;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
  const started = Date.now();
  try {
    const res = await doFetch('https://speed.cloudflare.com/__down?bytes=' + size, {
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res || !res.ok) throw new Error('O servidor de teste não respondeu.');
    const buf = await res.arrayBuffer();
    const seconds = Math.max((Date.now() - started) / 1000, 0.001);
    const downloaded = (buf && buf.byteLength) || size;
    return (downloaded * 8) / seconds / 1000000;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
