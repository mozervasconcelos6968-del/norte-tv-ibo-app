// Ligação com o painel IPTV (Supabase) SÓ para ler o WhatsApp que
// aparece na tela de login deste aplicativo ("Contate o revendedor
// para obter seu acesso"). Não muda o login do app.
//
// APP_CODE: código de identificação gravado dentro do app montado.
// - App do próprio dono (modelo): 'ibo'.
// - Aplicativo vendido: trocar pelo código gerado no painel ao
//   cadastrar a venda; é por esse código que o painel sabe de qual
//   revendedor é o aplicativo e qual número mostrar.
//
// Regra do número exibido na tela de login (dono, 2026-12-12):
// - Aparece o WhatsApp configurado no painel para ESTE aplicativo
//   (Admin edita o dele e o de qualquer app; revendedor edita só os
//   aplicativos dele).
// - No app do próprio dono, sem configuração vale o número dele.
// - No app do revendedor, se ele ainda não configurou o número dele
//   no painel, NÃO aparece o número do dono no lugar: a tela mostra
//   só o texto, sem número.
export const APP_CODE = 'ibo';
// Código do modelo (app do dono) — NÃO trocar ao montar app vendido;
// só o APP_CODE acima muda para o código do aplicativo vendido.
export const MODEL_APP_CODE = 'ibo';
export const OWNER_WHATSAPP = '5593992084808';
// Códigos dos aplicativos modelo (app do dono). Qualquer outro código
// é aplicativo vendido de um revendedor.
export const MODEL_APP_CODES = [
  'norte-tv', 'ntv-futebol', 'ibo', 'smart-player', 'vu-player-pro',
  'xciptv', 'color-play', 'nova-play', 'kids-player', 'norte-player',
];

const SUPABASE_URL = (
  (typeof process !== 'undefined' && process.env && process.env.EXPO_PUBLIC_SUPABASE_URL) ||
  ''
).replace(/\/+$/, '');
const SUPABASE_ANON_KEY =
  (typeof process !== 'undefined' && process.env && process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) || '';

// Só os dígitos; número brasileiro sem DDI ganha o 55 na frente.
// Devolve '' quando não é um número válido (12 ou 13 dígitos com DDI).
export function normalizeWhatsapp(value) {
  let d = String(value == null ? '' : value).replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length === 12 || d.length === 13 ? d : '';
}

// 5593992084808 -> "93 99208-4808"
export function formatWhatsapp(value) {
  const d = normalizeWhatsapp(value);
  if (!d) return '';
  const local = d.slice(2);
  const ddd = local.slice(0, 2);
  const rest = local.slice(2);
  const cut = rest.length - 4;
  return ddd + ' ' + rest.slice(0, cut) + '-' + rest.slice(cut);
}

// Decide o número que aparece na tela de login a partir do que veio
// do painel (ou null/'' quando não configurado ou sem conexão).
export function resolveDisplayWhatsapp(panelWhatsapp, appCode) {
  const fromPanel = normalizeWhatsapp(panelWhatsapp);
  // Pedido do dono (2026-12-16): o contato dele NÃO aparece no app,
  // nem vindo do painel. Só número de revendedor diferente do dele.
  if (fromPanel && fromPanel !== OWNER_WHATSAPP) return fromPanel;
  return '';
}

// Lê o WhatsApp deste aplicativo no painel (RPC iptv_app_whatsapp).
// Nunca lança erro: sem configuração no build, sem internet ou sem
// número cadastrado, devolve '' e a tela aplica a regra acima.
export async function fetchPanelWhatsapp() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return '';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    let res;
    try {
      res = await fetch(SUPABASE_URL + '/rest/v1/rpc/iptv_app_whatsapp', {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ p_code: APP_CODE }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) return '';
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return '';
    return normalizeWhatsapp(rows[0] && rows[0].whatsapp);
  } catch (e) {
    return '';
  }
}
