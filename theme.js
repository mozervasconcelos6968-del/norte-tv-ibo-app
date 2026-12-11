// Tema unico do app Norte tv (pedido nº 1 do Painel Norte Tech):
// cor principal laranja #ea580c, fundo vermelho bem escuro #1a0505.
// `colors.gold` e a cor de destaque/botoes; `colors.navy`/`navyDark`
// sao paineis e fundo das telas.
export const THEMES = [
  {
    id: 'norte',
    name: 'Norte tv',
    appName: 'NORTE TV',
    colors: {
      navy: '#2A0A0A',
      navyDark: '#1A0505',
      card: '#260808',
      cardLight: '#3A1010',
      gold: '#EA580C',
      onAccent: '#FFFFFF',
      text: '#FFFFFF',
      muted: '#F0B48A',
      danger: '#FF6B6B',
      border: '#5A2408',
      playerBg: '#000000',
    },
    logo: require('./assets/logo.png'),
    adaptiveIconBg: '#1A0505',
  },
];
export const THEME = THEMES[0];
export const DEFAULT_THEME_ID = THEMES[0].id;
export function getThemeById(id) {
  return THEMES.find((t) => t.id === id) || THEMES[0];
}
export function getTheme() {
  return THEME;
}
export default THEME;
