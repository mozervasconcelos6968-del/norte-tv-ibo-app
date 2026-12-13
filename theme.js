// Temas do app Norte tv (pedido nº 1 do Painel Norte Tech): o padrão
// continua laranja #ea580c sobre fundo vermelho bem escuro #1a0505;
// vermelho e verde são opções das Configurações (salvas no aparelho).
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
  {
    id: 'vermelho',
    name: 'Vermelho',
    appName: 'NORTE TV',
    colors: {
      navy: '#3A0A0A',
      navyDark: '#0F0505',
      card: '#241011',
      cardLight: '#331515',
      gold: '#E50914',
      onAccent: '#FFFFFF',
      text: '#FFFFFF',
      muted: '#D8A0A0',
      danger: '#FF6B6B',
      border: '#5A1A1A',
      playerBg: '#000000',
    },
    logo: require('./assets/logo.png'),
    adaptiveIconBg: '#000000',
  },
  {
    id: 'verde',
    name: 'Verde',
    appName: 'NORTE TV',
    colors: {
      navy: '#0A2E1F',
      navyDark: '#04120B',
      card: '#0F2B1D',
      cardLight: '#16382A',
      gold: '#22C55E',
      onAccent: '#04120B',
      text: '#FFFFFF',
      muted: '#9FD8B4',
      danger: '#FF6B6B',
      border: '#1E5A3A',
      playerBg: '#000000',
    },
    logo: require('./assets/logo.png'),
    adaptiveIconBg: '#000000',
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
