// IBO v1.1.2 — M3U grande sem travar: leitura em pedaços com progresso,
// cache compacto (abrir de novo não reparseia a lista), sem rebaixar a
// lista a cada abertura. Sem contato do dono, assinatura © Norte Coders.
// IBO v1.1.0 — lista M3U direta no app (colar URL, sem painel),
// além do login Xtream de antes. Nome exibido e icone IBO.
// Universal, laranja #ea580c sobre
// fundo #1a0505, sem banner automatico de destaques.
// Entrada UNIVERSAL: o usuário digita usuário + senha + DNS direto no app
// e autentica no Xtream — sem painel, sem cadastro, sem Supabase.
// Funciona com qualquer painel Xtream.
// Player HLS + fallback TS (expo-video). xtream.js NÃO foi alterado:
// endpoints, login e URLs de reprodução intactos.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  findNodeHandle,
  FlatList,
  Image,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import UpdateChecker from './updateChecker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import * as NavigationBar from 'expo-navigation-bar';
import { VideoView, useVideoPlayer } from 'expo-video';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as FileSystem from 'expo-file-system';
import {
  getLiveCategories,
  getLiveStreams,
  getSeries,
  getSeriesCategories,
  getSeriesInfo,
  getVodCategories,
  getVodStreams,
  liveStreamUrl,
  login,
  normalizeDns,
  seriesEpisodeUrl,
  vodStreamUrl,
} from './xtream';

import { THEMES, getThemeById, DEFAULT_THEME_ID } from './theme';
import { fetchTop10 } from './tmdb';
import {
  QUALITY_OPTIONS,
  ASPECT_OPTIONS,
  SUBTITLE_OPTIONS,
  DEFAULT_SETTINGS,
  normalizeSettings,
  bufferOptionsForQuality,
  pickSubtitleTrack,
  formatMbps,
  speedVerdict,
  measureDownloadSpeed,
} from './settings';
import {
  fetchPanelWhatsapp,
  formatWhatsapp,
  resolveDisplayWhatsapp,
} from './panelClient';
import * as Clipboard from 'expo-clipboard';
import {
  fetchM3uPlaylist,
  normalizeM3uUrl,
  parseCachedM3uAsync,
  serializeM3uCache,
  reviveM3uCache,
} from './m3u';
import appConfig from './app.json';

// Versão exibida na tela inicial: lida do app.json (a mesma que define
// a versão do build) — nunca fixa no código, para não mostrar a versão
// errada depois de um rebuild como aconteceu na v1.2.2 (mostrava v1.2.1).
const APP_VERSION = (appConfig && appConfig.expo && appConfig.expo.version) || '1.2.5';

// Todas as cores e o nome do app vêm de theme.js (3 temas prontos).
// O tema escolhido fica salvo no aparelho e vale para todas as telas.
// Tema unico: laranja #ea580c sobre fundo #1a0505 (pedido do painel).
const CREDS_KEY = '@norteibo:creds';
const FAVS_KEY = '@norteibo:favs';
const THEME_KEY = '@norteibo:theme';
const SHOW_ADULT_KEY = '@norteibo:showAdult';
const ADULT_PIN_KEY = '@norteibo:adultPin';
const DEFAULT_ADULT_PIN = '0000';
const SETTINGS_KEY = '@norteibo:settings';
// Marca do app: fixa (sem painel) — { login, appName, themeId,
// themeColors, logoUrl }. Fica salva no aparelho (ACTIVATION_KEY)
// para a próxima abertura.
// As credenciais do cliente (CREDS_KEY) guardam { dns, username,
// password } — a DNS é digitada pelo usuário na tela de login.
const ACTIVATION_KEY = '@norteibo:activation';

// ---- Navegação por controle remoto (TV Box / Android TV) ----
// IS_TV: true quando o app roda numa TV (Platform.isTV). Em TV os
// alvos e textos ficam maiores (makeStyles) e as telas ganham margem
// contra overscan; no celular nada muda.
// TvTouchable / TvInput: TouchableOpacity e TextInput com anel de foco
// dourado quando o controle remoto para sobre eles — no Android TV o
// foco do D-pad não tem destaque nenhum por padrão, então sem o anel o
// usuário não sabe onde está. São definidos no nível do módulo (e não
// dentro do AppInner) para não remontar a cada render; o estilo do anel
// depende do tema ativo, então o AppInner grava o estilo atual nestas
// variáveis a cada render e os componentes o leem.
// nextFocus* do Android TV aceita a tag numérica da view
// (findNodeHandle); a home usa isso para amarrar o movimento do foco
// entre o cartão Live, a grade 2x2 e os botões debaixo do banner.
const IS_TV = Platform.isTV;
let tvFocusRingStyle = null;
let tvInputFocusStyle = null;

const TvTouchable = React.forwardRef(function TvTouchable(props, ref) {
  const { children, style, onFocus, onBlur, noRing, ...rest } = props;
  const [focused, setFocused] = useState(false);
  return (
    <TouchableOpacity
      ref={ref}
      {...rest}
      onFocus={(e) => {
        setFocused(true);
        if (onFocus) onFocus(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        if (onBlur) onBlur(e);
      }}
      style={[style, focused && !noRing && tvFocusRingStyle]}
    >
      {children}
    </TouchableOpacity>
  );
});

function TvInput(props) {
  const { style, onFocus, onBlur, ...rest } = props;
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      {...rest}
      onFocus={(e) => {
        setFocused(true);
        if (onFocus) onFocus(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        if (onBlur) onBlur(e);
      }}
      style={[style, focused && tvInputFocusStyle]}
    />
  );
}

// ---- Conteúdo adulto: detecção pelo NOME da categoria ----
// Uma categoria é adulta quando o nome contém um destes termos
// (sem diferenciar maiúsculas/minúsculas nem acentos). Não há nenhuma
// lista de conteúdo no app: a decisão é só pelo nome que vem do painel.
// Vale para TV ao vivo, filmes e séries.
// Termos já normalizados (sem acento): antes cada item da lista
// normalizava os 8 termos de novo — numa lista de 100 mil itens
// eram ~800 mil normalizações só para esconder o adulto.
const ADULT_TERMS = ['adult', 'xxx', 'porn', '+18', '18+', 'erotic', 'erotico', 'sexo'];

function normText(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const adultNameCache = new Map();
function isAdultCategoryName(name) {
  const key = name || '';
  let v = adultNameCache.get(key);
  if (v === undefined) {
    const n = normText(key);
    v = !!n && ADULT_TERMS.some((t) => n.includes(t));
    if (adultNameCache.size > 4000) adultNameCache.clear();
    adultNameCache.set(key, v);
  }
  return v;
}

// Termos que identificam uma categoria de esporte (nome da categoria
// Xtream, sem diferenciar maiúsculas/minúsculas nem acentos). Usado
// pelo "Sports Guide" da tela inicial.
const SPORT_TERMS = ['esport', 'sport', 'futebol', 'soccer', 'futbol'];

function isSportsGroupName(name) {
  const n = normText(name);
  if (!n) return false;
  return SPORT_TERMS.some((t) => n.includes(t));
}

function catIsAdult(cat) {
  return !!cat && isAdultCategoryName(cat.category_name);
}

// Um item (canal/filme/série) é adulto quando o nome da categoria dele
// é adulto — pelo category_name do próprio item ou pela categoria
// correspondente na lista (via category_id).
function itemIsAdult(item, cats) {
  if (!item) return false;
  if (item._adult != null) return item._adult;
  if (isAdultCategoryName(item.category_name)) return true;
  const cat = (cats || []).find((c) => String(c.category_id) === String(item.category_id));
  return catIsAdult(cat);
}

function fmtExp(expDate) {
  const ts = parseInt(expDate, 10);
  if (!ts) return '';
  const d = new Date(ts * 1000);
  return d.toLocaleDateString('pt-BR');
}

function fmtClock(unixTs) {
  if (!unixTs) return '';
  const d = new Date(unixTs * 1000);
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// get_short_epg devolve start/stop como timestamp ou string de data.
function epgTs(v) {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const p = Date.parse(v);
  return Number.isFinite(p) ? Math.floor(p / 1000) : 0;
}

function Poster({ uri, label, style, styles }) {
  if (uri) {
    return <Image source={{ uri }} style={[styles.poster, style]} resizeMode="cover" />;
  }
  return (
    <View style={[styles.poster, styles.posterFallback, style]}>
      <Text style={styles.posterFallbackText}>{label ? label.slice(0, 1).toUpperCase() : '▶'}</Text>
    </View>
  );
}

function Thumb({ uri, label, styles }) {
  if (uri) {
    return <Image source={{ uri }} style={styles.thumb} resizeMode="cover" />;
  }
  return (
    <View style={[styles.thumb, styles.thumbFallback]}>
      <Text style={styles.thumbFallbackText}>{label ? label.slice(0, 1).toUpperCase() : '▶'}</Text>
    </View>
  );
}

function PlayerScreen({ url, title, onBack, onToggleTs, isTs, styles, settings }) {
  const playerSettings = normalizeSettings(settings);
  const player = useVideoPlayer(url, (p) => {
    try {
      p.bufferOptions = bufferOptionsForQuality(playerSettings.quality);
    } catch (e) {
      // buffer padrão do player
    }
    p.play();
  });
  // Qualidade/formato/legenda das Configurações valem neste player:
  // buffer conforme a qualidade e faixa de legenda conforme a
  // preferência (quando o vídeo oferece legenda embutida).
  useEffect(() => {
    try {
      player.bufferOptions = bufferOptionsForQuality(playerSettings.quality);
    } catch (e) {
      // buffer padrão do player
    }
    function applySubtitle() {
      try {
        player.subtitleTrack = pickSubtitleTrack(
          player.availableSubtitleTracks,
          playerSettings.subtitles
        );
      } catch (e) {
        // sem legenda neste vídeo
      }
    }
    applySubtitle();
    let sub = null;
    try {
      sub = player.addListener('availableSubtitleTracksChange', applySubtitle);
    } catch (e) {
      // faixas de legenda não avisam neste aparelho
    }
    return () => {
      try {
        if (sub) sub.remove();
      } catch (e) {
        // sem inscrição para remover
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, playerSettings.quality, playerSettings.subtitles]);
  // Pausado ou tocando — sincronizado com o player (o evento
  // 'playingChange' também cobre pausa feita pelos controles nativos).
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    let sub = null;
    try {
      sub = player.addListener('playingChange', (e) => setPaused(!e.isPlaying));
    } catch (e) {
      // sem sincronização com os controles nativos
    }
    return () => {
      try {
        if (sub) sub.remove();
      } catch (e) {
        // sem inscrição para remover
      }
    };
  }, [player]);
  function togglePlay() {
    try {
      if (player.playing) player.pause();
      else player.play();
    } catch (e) {
      // toque ignorado
    }
  }
  useEffect(() => {
    // App inteiro em paisagem: o player continua travado em paisagem.
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
    };
  }, []);
  return (
    <View style={styles.playerWrap}>
      <View style={styles.videoArea}>
        <VideoView
          key={url}
          style={styles.video}
          player={player}
          allowsFullscreen
          allowsPictureInPicture
          contentFit={playerSettings.aspect}
          nativeControls
        />
        {IS_TV ? (
          // TV: área do vídeo focável pelo controle — Enter pausa/retoma
          // (o VideoView sozinho não recebe o Enter de forma confiável).
          // Sem anel de foco (a tela inteira é o vídeo); quando pausado
          // aparece o selo "Pausado". No celular não existe: o toque
          // continua abrindo os controles nativos como antes.
          <TvTouchable
            noRing
            style={styles.playerTouch}
            hasTVPreferredFocus
            onPress={togglePlay}
          >
            {paused ? (
              <View style={styles.pausedBadge}>
                <Text style={styles.pausedBadgeText}>❚❚  Pausado</Text>
                <Text style={styles.pausedBadgeSub}>Enter para continuar • Voltar para sair</Text>
              </View>
            ) : null}
          </TvTouchable>
        ) : null}
      </View>
      <View style={styles.playerBar}>
        <TvTouchable onPress={onBack} style={styles.playerBtn}>
          <Text style={styles.playerBtnText}>‹ Voltar</Text>
        </TvTouchable>
        <Text style={styles.playerTitle} numberOfLines={1}>
          {title}
        </Text>
        {onToggleTs ? (
          <TvTouchable onPress={onToggleTs} style={styles.playerBtn}>
            <Text style={styles.playerBtnText}>{isTs ? 'Usar HLS' : 'Tentar TS'}</Text>
          </TvTouchable>
        ) : (
          <View style={{ width: 90 }} />
        )}
      </View>
    </View>
  );
}

// Cabeçalho (com busca) e coluna de categorias ficam FORA do
// AppInner de propósito: componente definido dentro do AppInner é
// recriado a cada render e o React remonta o campo de busca a cada
// tecla — o teclado fechava enquanto a pessoa escrevia. Fora, o
// campo é o mesmo durante a digitação inteira e o teclado fica aberto.
function HeaderBar({ title, onBack, backLabel, search, setSearch, searchPlaceholder, styles, appName, validity, userLine, muted, onLogout }) {
  return (
    <View style={styles.header}>
      <TvTouchable onPress={onBack} style={styles.backBtn}>
        <Text style={styles.backBtnText}>‹ {backLabel || 'Início'}</Text>
      </TvTouchable>
      <View style={styles.headerCenter}>
        <Text style={styles.headerTitle}>{appName}</Text>
        <Text style={styles.headerSub}>
          {validity}
          {userLine}
        </Text>
      </View>
      {search !== undefined ? (
        <TvInput
          style={styles.searchTop}
          value={search}
          onChangeText={setSearch}
          placeholder={searchPlaceholder || 'Buscar...'}
          placeholderTextColor={muted}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          blurOnSubmit={false}
        />
      ) : (
        <View style={{ flex: 1.4 }} />
      )}
      <TvTouchable onPress={onLogout} style={styles.logoutBtn}>
        <Text style={styles.logoutText}>Sair</Text>
      </TvTouchable>
    </View>
  );
}

function CatColumn({ cats, catId, setCatId, counts, showFavs, styles, visibleLiveTotal, favsCount, liveCatCounts, onOpenCategory }) {
  // FlatList (virtualizada): lista grande tem centenas de categorias
  // e o ScrollView antigo montava TODAS de uma vez ao abrir a seção.
  return (
    <View style={styles.catCol}>
      <Text style={styles.colTitle}>CATEGORIAS</Text>
      <FlatList
        data={cats}
        keyExtractor={(c) => String(c.category_id)}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        removeClippedSubviews
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        ListHeaderComponent={
          <>
            <TvTouchable
              style={[styles.catItem, catId === '' && styles.catItemActive]}
              onPress={() => setCatId('')}
            >
              <Text style={[styles.catItemText, catId === '' && styles.catItemTextActive]} numberOfLines={1}>
                Todas{counts ? ` (${visibleLiveTotal})` : ''}
              </Text>
            </TvTouchable>
            {showFavs ? (
              <TvTouchable
                style={[styles.catItem, catId === '__fav' && styles.catItemActive]}
                onPress={() => setCatId('__fav')}
              >
                <Text style={[styles.catItemText, catId === '__fav' && styles.catItemTextActive]} numberOfLines={1}>
                  ★ Favoritos ({favsCount})
                </Text>
              </TvTouchable>
            ) : null}
          </>
        }
        renderItem={({ item: c }) => (
          <TvTouchable
            style={[styles.catItem, String(catId) === String(c.category_id) && styles.catItemActive]}
            onPress={() => onOpenCategory(c, setCatId)}
          >
            <Text
              style={[styles.catItemText, String(catId) === String(c.category_id) && styles.catItemTextActive]}
              numberOfLines={1}
            >
              {c.category_name}
              {counts && liveCatCounts[String(c.category_id)]
                ? ` (${liveCatCounts[String(c.category_id)]})`
                : ''}
            </Text>
          </TvTouchable>
        )}
      />
    </View>
  );
}

function AppInner() {
  // login | home | live | vod | series | fav | replay | episodes | player
  const [screen, setScreen] = useState('login');
  // Marca do app salva: { login, appName, themeId, themeColors,
  // logoUrl } — fixa (sem painel) e vale em todas as telas.
  const [activation, setActivation] = useState(null);
  // A URL da logo quebrou (ou não carregou): o cabeçalho mostra o nome
  // do app como texto em vez de ficar em branco. Zera quando a logo muda.
  const [logoBroken, setLogoBroken] = useState(false);
  // Top 10 da semana (TMDB) para o carrossel da tela inicial: filmes e
  // séries em alta, trocando sozinhos a cada ~6s. Sem chave do TMDB ou
  // sem internet, o carrossel fica vazio e a área do banner some.
  const [top10, setTop10] = useState([]);
  const [top10Idx, setTop10Idx] = useState(0);
  const [top10Detail, setTop10Detail] = useState(null);
  const top10LoadedRef = useRef(false);
  // Aviso na tela inicial (ex: nenhuma categoria de esporte na lista).
  const [homeNotice, setHomeNotice] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // DNS digitada pelo usuário (login universal): endereço do painel
  // Xtream dele (ex.: http://seupainel.com:8080).
  const [dns, setDns] = useState('');
  // Modo de entrada: 'xtream' (usuário/senha/DNS) ou 'm3u' (colar a
  // URL da lista direto no app, sem painel).
  const [loginMode, setLoginMode] = useState('xtream');
  const [m3uUrl, setM3uUrl] = useState('');
  const [m3uName, setM3uName] = useState('');
  const [creds, setCreds] = useState(null);
  const [userInfo, setUserInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  // Progresso da leitura da lista M3U (0-100) ou null fora dela.
  const [m3uProgress, setM3uProgress] = useState(null);
  const [error, setError] = useState('');
  const [booting, setBooting] = useState(true);
  // WhatsApp exibido na tela de login: vem do painel pelo código
  // gravado neste app. No app do dono vale o número dele; no app
  // vendido sem número configurado fica '' e a tela mostra só o
  // texto, sem número (nunca o número do dono).
  const [displayWhatsapp, setDisplayWhatsapp] = useState(() => resolveDisplayWhatsapp(''));
  useEffect(() => {
    let alive = true;
    fetchPanelWhatsapp().then((num) => {
      if (alive) setDisplayWhatsapp(resolveDisplayWhatsapp(num));
    });
    return () => { alive = false; };
  }, []);
  // Configurações salvas no aparelho (qualidade/formato/legenda).
  const [appSettings, setAppSettings] = useState(DEFAULT_SETTINGS);
  const [speedTesting, setSpeedTesting] = useState(false);
  const [speedResult, setSpeedResult] = useState('');
  const [cacheMsg, setCacheMsg] = useState('');

  // Listas carregadas uma vez por seção (tudo de uma vez; filtro é local).
  const [liveCats, setLiveCats] = useState([]);
  const [liveItems, setLiveItems] = useState([]);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [vodCats, setVodCats] = useState([]);
  const [vodItems, setVodItems] = useState([]);
  const [vodLoaded, setVodLoaded] = useState(false);
  const [seriesCats, setSeriesCats] = useState([]);
  const [seriesItems, setSeriesItems] = useState([]);
  const [seriesLoaded, setSeriesLoaded] = useState(false);
  const [loadingList, setLoadingList] = useState(false);

  const [liveCatId, setLiveCatId] = useState('');
  const [liveSearch, setLiveSearch] = useState('');
  const [vodCatId, setVodCatId] = useState('');
  const [vodSearch, setVodSearch] = useState('');
  const [seriesCatId, setSeriesCatId] = useState('');
  const [seriesSearch, setSeriesSearch] = useState('');

  const [selected, setSelected] = useState(null); // canal ao vivo destacado
  const [epg, setEpg] = useState({ loading: false, current: null, next: null });
  const epgSeq = useRef(0);

  const [favs, setFavs] = useState([]); // stream_id (ao vivo), salvos no aparelho
  const loadingRef = useRef(new Set()); // cargas em andamento por seção

  // Refs dos cartões da home para amarrar o foco do controle remoto
  // (nextFocus*): Live, grade 2x2 e o primeiro botão de ações.
  const liveTileRef = useRef(null);
  const moviesTileRef = useRef(null);
  const seriesTileRef = useRef(null);
  const sportsTileRef = useRef(null);
  const changeTileRef = useRef(null);
  const firstActionRef = useRef(null);
  // Refs do carrossel Top 10 da home (banner + setas ‹ ›).
  const bannerRef = useRef(null);
  const bannerPrevRef = useRef(null);
  const bannerNextRef = useRef(null);
  // Tags numéricas (findNodeHandle) dos cartões da home, resolvidas
  // quando a home monta — sem elas o nextFocus* não tem para onde ir.
  const [homeFocusTags, setHomeFocusTags] = useState(null);

  useEffect(() => {
    if (screen !== 'home') return;
    const t = setTimeout(() => {
      setHomeFocusTags({
        live: findNodeHandle(liveTileRef.current),
        movies: findNodeHandle(moviesTileRef.current),
        series: findNodeHandle(seriesTileRef.current),
        sports: findNodeHandle(sportsTileRef.current),
        change: findNodeHandle(changeTileRef.current),
        firstAction: findNodeHandle(firstActionRef.current),
        banner: findNodeHandle(bannerRef.current),
        bannerPrev: findNodeHandle(bannerPrevRef.current),
        bannerNext: findNodeHandle(bannerNextRef.current),
      });
    }, 100);
    return () => clearTimeout(t);
  }, [screen]);

  // Top 10 da semana: carrega uma vez por sessão quando a home abre.
  useEffect(() => {
    if (screen === 'home') loadTop10();
  }, [screen]);

  // Carrossel automático: troca o item do Top 10 sozinho a cada 6s
  // enquanto a home está na tela. O timer reinicia a cada troca
  // (inclusive manual, pelas setas), para dar 6s inteiros por item.
  useEffect(() => {
    if (screen !== 'home' || top10.length < 2) return;
    const t = setInterval(() => setTop10Idx((i) => (i + 1) % top10.length), 6000);
    return () => clearInterval(t);
  }, [screen, top10.length, top10Idx]);

  const [playing, setPlaying] = useState(null); // { url, title, live, streamId }
  const [playerReturn, setPlayerReturn] = useState('home');
  const [isTs, setIsTs] = useState(false);

  // Tema escolhido (salvo no aparelho; 'norte' é o padrão).
  const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
  // Tema trocado à mão nesta sessão (tem prioridade sobre a marca
  // até fechar o app; na próxima abertura a marca volta).
  const [manualThemeId, setManualThemeId] = useState(null);
  const [showThemes, setShowThemes] = useState(false);

  // ---- Conteúdo adulto (bloqueio por senha) ----
  // showAdult: mostrar as categorias adultas nas listas (padrão:
  // escondidas — quando escondidas, nem aparecem). Salvo no aparelho.
  // adultPin: senha do conteúdo adulto (padrão 0000). Salva no aparelho.
  // adultUnlocked: liberado nesta sessão (volta a pedir ao fechar o app).
  const [showAdult, setShowAdult] = useState(false);
  const [adultPin, setAdultPin] = useState(DEFAULT_ADULT_PIN);
  const [adultUnlocked, setAdultUnlocked] = useState(false);
  // pinModal: { title } quando o app está pedindo a senha para liberar
  // uma categoria ou um item adulto. A ação pendente fica no ref abaixo.
  const [pinModal, setPinModal] = useState(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const pendingAdultAction = useRef(null);
  // Troca de senha (ajustes): senha atual + senha nova.
  const [pinChangeOpen, setPinChangeOpen] = useState(false);
  const [pinCurrent, setPinCurrent] = useState('');
  const [pinNew, setPinNew] = useState('');
  const [pinChangeMsg, setPinChangeMsg] = useState('');
  // Tema efetivo: a marca do app (fixa, sem painel) tem prioridade
  // na abertura do app — app_name, logo e tema vêm do tema embutido.
  // theme_id 'custom' mescla theme_colors por cima do tema base; os 3
  // ids embutidos usam o tema pronto. O seletor manual continua existindo
  // e vale nesta sessão (manualThemeId). Sem marca, vale o tema salvo.
  const theme = useMemo(() => {
    const baseId =
      manualThemeId ||
      (activation && activation.themeId && activation.themeId !== 'custom'
        ? activation.themeId
        : themeId);
    const base = getThemeById(baseId);
    const colors = { ...base.colors };
    if (activation && activation.themeId === 'custom' && !manualThemeId && activation.themeColors) {
      Object.assign(colors, activation.themeColors);
    }
    return {
      ...base,
      appName: 'IBO', // fixo: ignora marca antiga salva ("NORTE TV") de versoes anteriores
      // Sem logo remota, usa o logo local do tema (assets/icon.png):
      // o cabeçalho mostra a logo do app.
      logo: base.logo, // logo IBO local fixa (ignora logo antiga salva)
      colors,
    };
  }, [themeId, manualThemeId, activation]);
  // Se a logo local muda, tenta carregar de novo em vez de ficar no
  // fallback de texto por causa de um erro antigo.
  useEffect(() => {
    setLogoBroken(false);
  }, [activation && activation.logoUrl]);

  const APP_NAME = theme.appName;
  const styles = useMemo(() => makeStyles(theme.colors), [theme]);
  // O anel de foco do controle remoto usa as cores do tema ativo:
  // o AppInner grava o estilo aqui e os TvTouchable/TvInput o leem.
  tvFocusRingStyle = styles.tvFocused;
  tvInputFocusStyle = styles.tvInputFocused;
  // Cores usadas soltas no JSX (fora do StyleSheet).
  const NAVY = theme.colors.navy;
  const GOLD = theme.colors.gold;
  const MUTED = theme.colors.muted;

  const [seriesDetail, setSeriesDetail] = useState(null); // { info, series }
  const [loadingSeries, setLoadingSeries] = useState(false);

  useEffect(() => {
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    // Modo imersivo: esconde a barra de navegação do Android (a faixa
    // preta lateral em paisagem). Com 'overlay-swipe' a barra só aparece
    // se o usuário deslizar da borda, por cima do app, e some sozinha.
    NavigationBar.setVisibilityAsync('hidden').catch(() => {});
    NavigationBar.setBehaviorAsync('overlay-swipe').catch(() => {});
    (async () => {
      try {
        const savedTheme = await AsyncStorage.getItem(THEME_KEY);
        if (savedTheme) setThemeId(savedTheme);
      } catch (e) {
        // tema padrão
      }
      try {
        const savedShow = await AsyncStorage.getItem(SHOW_ADULT_KEY);
        if (savedShow !== null) setShowAdult(savedShow === '1');
      } catch (e) {
        // categorias adultas escondidas (padrão)
      }
      try {
        const savedPin = await AsyncStorage.getItem(ADULT_PIN_KEY);
        if (savedPin) setAdultPin(savedPin);
      } catch (e) {
        // senha padrão 0000
      }
      try {
        const rawSettings = await AsyncStorage.getItem(SETTINGS_KEY);
        if (rawSettings) setAppSettings(normalizeSettings(JSON.parse(rawSettings)));
      } catch (e) {
        // configurações padrão
      }
      try {
        const rawFav = await AsyncStorage.getItem(FAVS_KEY);
        if (rawFav) setFavs(JSON.parse(rawFav));
      } catch (e) {
        // sem favoritos salvos
      }

      // Marca do app salva na última sessão (vale até "Trocar playlist"
      // limpar).
      let savedActivation = null;
      try {
        const rawAct = await AsyncStorage.getItem(ACTIVATION_KEY);
        if (rawAct) savedActivation = JSON.parse(rawAct);
      } catch (e) {
        // sem marca salva
      }
      if (savedActivation) setActivation(savedActivation);
      try {
        // Credenciais salvas: entra direto na home com a DNS salva.
        // Se a DNS, o usuário ou a senha estiverem errados, volta
        // para a tela de login com o motivo (doLogin lança o erro).
        const raw = await AsyncStorage.getItem(CREDS_KEY);
        if (raw) {
          const c = JSON.parse(raw);
          if (c.mode === 'm3u' && c.m3uUrl) {
            // Lista M3U salva: baixa de novo e entra direto.
            setLoginMode('m3u');
            setM3uUrl(c.m3uUrl || '');
            setM3uName(c.name || '');
            try {
              await doM3uLogin(c.m3uUrl, c.name || '', true);
            } catch (e) {
              setError(e.message || 'Falha ao carregar a lista salva');
            }
          } else if (c.username && c.password && c.dns) {
            setUsername(c.username || '');
            setPassword(c.password || '');
            setDns(c.dns || '');
            try {
              await doLogin(c.username, c.password, c.dns, true);
            } catch (e) {
              setError(e.message || 'Falha ao entrar');
            }
          }
        }
        // Sem credenciais salvas (ou login falhou): fica na tela de login.
      } catch (e) {
        // sem credenciais salvas: fica na tela de login
      } finally {
        setBooting(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Botão Voltar (controle remoto e Android) ----
  // Volta de tela em tela — player → lista → home → login — sem travar
  // e sem sair do app de repente: o Voltar nunca fecha o app. Na tela
  // de login ele não faz nada; nos modais de senha e no seletor de
  // temas ele só fecha o que está aberto.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (pinModal) {
        setPinModal(null);
        setPinInput('');
        setPinError('');
        return true;
      }
      if (pinChangeOpen) {
        setPinChangeOpen(false);
        return true;
      }
      if (showThemes) {
        setShowThemes(false);
        return true;
      }
      if (screen === 'player') {
        setScreen(playerReturn || 'home');
        return true;
      }
      if (screen === 'episodes') {
        setScreen('series');
        return true;
      }
      if (screen === 'home') {
        setScreen('login');
        return true;
      }
      if (screen === 'login') {
        return true;
      }
      setScreen('home');
      return true;
    });
    return () => sub.remove();
  }, [screen, pinModal, pinChangeOpen, showThemes, playerReturn]);



  // Entrada UNIVERSAL (único modo do app): o usuário digita usuário
  // + senha + DNS direto na tela de login e o app autentica no Xtream
  // com essa DNS — sem painel, sem cadastro. A senha é validada ao
  // vivo contra o Xtream. Erros em pt-BR, direto para a tela de login.
  // Mapeia o HTTP 401/403 do Xtream (DNS, usuário ou senha errados)
  // para uma mensagem clara em vez de "HTTP 401".
  function friendlyLoginError(e) {
    const m = (e && e.message) || 'Falha ao entrar';
    if (/HTTP 40[13]/.test(m)) return 'DNS, usuário ou senha inválidos — confira os 3 campos.';
    if (/HTTP \d+/.test(m)) return 'O painel não respondeu (' + m + ') — confira a DNS.';
    return m;
  }

  async function doLogin(u, p, d, silent) {
    setError('');
    setBusy(true);
    try {
      const dnsNorm = normalizeDns(d);
      if (!dnsNorm) {
        throw new Error('Preencha a DNS do painel (ex.: http://seupainel.com:8080).');
      }
      const data = await login(dnsNorm, u, p);
      // Marca fixa do app: vale já nesta sessão e fica salva para a
      // próxima abertura.
      const brand = {
        login: u,
        appName: 'IBO',
        themeId: 'norte',
        themeColors: null,
        logoUrl: '',
      };
      setActivation(brand);
      setManualThemeId(null);
      try {
        await AsyncStorage.setItem(ACTIVATION_KEY, JSON.stringify(brand));
      } catch (e) {
        // marca fica só nesta sessão
      }
      const c = { dns: dnsNorm, username: u, password: p };
      setCreds(c);
      setUserInfo(data.user_info || null);
      await AsyncStorage.setItem(CREDS_KEY, JSON.stringify(c));
      setLiveCatId('');
      setLiveSearch('');
      setSelected(null);
      setScreen('home');
    } catch (e) {
      if (!silent) setError(friendlyLoginError(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }

  // Entrada por LISTA M3U direta: cola a URL, o app baixa a lista,
  // separa canais/filmes/séries e salva a URL no aparelho (na próxima
  // abertura entra sozinho). Sem painel, sem cadastro.
  // Pré-calcula adulto/busca UMA vez por item. Antes cada filtro
  // procurava a categoria de cada item (lista grande = travava).
  function prepItems(cats, items) {
    const adultIds = new Set();
    const knownIds = new Set();
    (cats || []).forEach((c) => {
      knownIds.add(String(c.category_id));
      if (catIsAdult(c)) adultIds.add(String(c.category_id));
    });
    (items || []).forEach((it) => {
      const id = String(it.category_id);
      // Categoria conhecida decide sozinha; o nome do item só é
      // consultado quando a categoria não está na lista.
      it._adult = adultIds.has(id)
        ? true
        : knownIds.has(id)
          ? false
          : isAdultCategoryName(it.category_name);
      it._q = (it.name || '').toLowerCase();
    });
    return items;
  }

  function applyM3uData(parsed) {
    prepItems(parsed.live.categories, parsed.live.streams);
    prepItems(parsed.vod.categories, parsed.vod.streams);
    prepItems(parsed.series.categories, parsed.series.streams);
    setLiveCats(parsed.live.categories);
    setLiveItems(parsed.live.streams);
    setLiveLoaded(true);
    setVodCats(parsed.vod.categories);
    setVodItems(parsed.vod.streams);
    setVodLoaded(true);
    setSeriesCats(parsed.series.categories);
    setSeriesItems(parsed.series.streams);
    setSeriesLoaded(true);
  }

  // Cache da lista M3U no aparelho (v2, compacto): abrir o app de
  // novo NÃO relê nem reparseia o texto cru da lista (30 MB+ numa
  // lista grande) — revive o JSON compacto, ~10x mais rápido. E a
  // lista só é rebaixada em segundo plano se o cache tiver mais de
  // 12h (antes baixava e reparseava TUDO a cada abertura, travando
  // de novo logo depois de entrar). Recarregar na home força.
  const M3U_CACHE_FILE = (FileSystem.documentDirectory || '') + 'm3u-cache-v2.json';
  const M3U_CACHE_META = (FileSystem.documentDirectory || '') + 'm3u-cache-v2-meta.json';
  const M3U_CACHE_OLD = (FileSystem.documentDirectory || '') + 'm3u-cache.txt';
  const M3U_CACHE_OLD_META = (FileSystem.documentDirectory || '') + 'm3u-cache-url.txt';
  const M3U_REFRESH_MS = 12 * 60 * 60 * 1000;

  function m3uProgressCb() {
    let last = -1;
    return (pct) => {
      if (pct === last) return;
      last = pct;
      setM3uProgress(pct);
    };
  }

  async function saveM3uCache(url, parsed) {
    if (!parsed || !FileSystem.documentDirectory) return;
    try {
      await FileSystem.writeAsStringAsync(M3U_CACHE_FILE, serializeM3uCache(parsed));
      await FileSystem.writeAsStringAsync(
        M3U_CACHE_META,
        JSON.stringify({ url, savedAt: Date.now(), total: parsed.total })
      );
    } catch (e) { /* cache é bônus */ }
  }

  // Devolve { parsed, savedAt } ou null.
  async function readM3uCache(url) {
    if (!FileSystem.documentDirectory) return null;
    try {
      const meta = JSON.parse(await FileSystem.readAsStringAsync(M3U_CACHE_META));
      if (meta && meta.url === url) {
        const parsed = reviveM3uCache(
          await FileSystem.readAsStringAsync(M3U_CACHE_FILE)
        );
        if (parsed) return { parsed, savedAt: meta.savedAt || 0 };
      }
    } catch (e) { /* sem cache v2: tenta o antigo abaixo */ }
    try {
      // Migração do cache da v1.1.1 (texto cru): lê uma última vez
      // em pedaços e já grava no formato compacto.
      const savedUrl = await FileSystem.readAsStringAsync(M3U_CACHE_OLD_META);
      if (savedUrl !== url) return null;
      const text = await FileSystem.readAsStringAsync(M3U_CACHE_OLD);
      const parsed = await parseCachedM3uAsync(text, m3uProgressCb());
      if (!parsed) return null;
      saveM3uCache(url, parsed);
      return { parsed, savedAt: Date.now() };
    } catch (e) {
      return null;
    }
  }

  async function doM3uLogin(rawUrl, name, silent) {
    setError('');
    setBusy(true);
    try {
      const url = normalizeM3uUrl(rawUrl);
      if (!url) throw new Error('Cole a URL da lista M3U.');
      // Abertura com lista salva: entra pelo cache compacto na hora.
      // Só rebaixa em segundo plano (depois de entrar, sem travar)
      // se o cache estiver velho (+12h) — e só troca a tela se a
      // lista tiver mudado de tamanho.
      let parsed = null;
      const cached = silent ? await readM3uCache(url) : null;
      if (cached) {
        parsed = cached.parsed;
        if (Date.now() - cached.savedAt > M3U_REFRESH_MS) {
          setTimeout(() => {
            fetchM3uPlaylist(url)
              .then((fresh) => {
                saveM3uCache(url, fresh);
                if (fresh.total !== parsed.total) applyM3uData(fresh);
              })
              .catch(() => {});
          }, 10000);
        }
      } else {
        parsed = await fetchM3uPlaylist(url, 90000, m3uProgressCb());
        saveM3uCache(url, parsed);
      }
      const listName = (name || '').trim() || 'Minha lista';
      const brand = {
        login: listName,
        appName: 'IBO',
        themeId: 'norte',
        themeColors: null,
        logoUrl: '',
      };
      setActivation(brand);
      setManualThemeId(null);
      try {
        await AsyncStorage.setItem(ACTIVATION_KEY, JSON.stringify(brand));
      } catch (e) {
        // marca fica só nesta sessão
      }
      const c = { mode: 'm3u', m3uUrl: url, name: listName };
      setCreds(c);
      setUserInfo({ username: listName, m3uTotal: parsed.total });
      await AsyncStorage.setItem(CREDS_KEY, JSON.stringify(c));
      applyM3uData(parsed);
      setLiveCatId('');
      setLiveSearch('');
      setSelected(null);
      setScreen('home');
      return parsed;
    } catch (e) {
      if (!silent) setError(e.message || 'Falha ao carregar a lista');
      throw e;
    } finally {
      setBusy(false);
      setM3uProgress(null);
    }
  }

  // Recarrega a lista M3U salva (botão Recarregar / seção vazia):
  // baixa de novo na hora, com progresso, e renova o cache.
  async function reloadM3u() {
    if (!creds || creds.mode !== 'm3u') return null;
    try {
      const parsed = await fetchM3uPlaylist(creds.m3uUrl, 90000, (pct) => {
        setM3uProgress(pct);
        setHomeNotice('Atualizando lista... ' + pct + '%');
      });
      saveM3uCache(creds.m3uUrl, parsed);
      applyM3uData(parsed);
      setUserInfo({ username: creds.name || 'Minha lista', m3uTotal: parsed.total });
      return { categories: parsed.live.categories, streams: parsed.live.streams };
    } finally {
      setM3uProgress(null);
    }
  }

  // Top 10 da semana (TMDB): filmes e séries em alta, para o carrossel
  // da tela inicial. Carrega uma vez por sessão; em falha (sem chave,
  // sem internet, TMDB fora) devolve vazio e a área do banner some —
  // nada quebra.
  async function loadTop10(force) {
    if (top10LoadedRef.current && !force) return;
    top10LoadedRef.current = true;
    try {
      const items = await fetchTop10();
      if (items && items.length) {
        setTop10(items);
        setTop10Idx(0);
      }
    } catch (e) {
      // sem Top 10: a área do banner some
    }
  }

  function top10Prev() {
    if (top10.length < 2) return;
    setTop10Idx((i) => (i - 1 + top10.length) % top10.length);
  }

  function top10Next() {
    if (top10.length < 2) return;
    setTop10Idx((i) => (i + 1) % top10.length);
  }


  async function loadLive() {
    if (!creds) return null;
    if (creds.mode === 'm3u') {
      if (liveLoaded) return { categories: liveCats, streams: liveItems };
      try {
        return await reloadM3u();
      } catch (e) {
        setError(e.message || 'Falha ao carregar a lista');
        return null;
      }
    }
    if (liveLoaded) return { categories: liveCats, streams: liveItems };
    if (loadingRef.current.has('live')) return null;
    loadingRef.current.add('live');
    setLoadingList(true);
    try {
      const [categories, streams] = await Promise.all([
        getLiveCategories(creds.dns, creds.username, creds.password),
        getLiveStreams(creds.dns, creds.username, creds.password),
      ]);
      setLiveCats(categories);
      setLiveItems(prepItems(categories, streams));
      setLiveLoaded(true);
      return { categories, streams };
    } catch (e) {
      setError(e.message || 'Falha ao carregar a lista');
      return null;
    } finally {
      loadingRef.current.delete('live');
      if (loadingRef.current.size === 0) setLoadingList(false);
    }
  }

  async function loadVod() {
    if (!creds || vodLoaded || loadingRef.current.has('vod')) return;
    if (creds.mode === 'm3u') return; // já veio junto com a lista
    loadingRef.current.add('vod');
    setLoadingList(true);
    try {
      const [categories, streams] = await Promise.all([
        getVodCategories(creds.dns, creds.username, creds.password),
        getVodStreams(creds.dns, creds.username, creds.password),
      ]);
      setVodCats(categories);
      setVodItems(prepItems(categories, streams));
      setVodLoaded(true);
    } catch (e) {
      setError(e.message || 'Falha ao carregar os filmes');
    } finally {
      loadingRef.current.delete('vod');
      if (loadingRef.current.size === 0) setLoadingList(false);
    }
  }

  async function loadSeriesList() {
    if (!creds || seriesLoaded || loadingRef.current.has('series')) return;
    if (creds.mode === 'm3u') return; // já veio junto com a lista
    loadingRef.current.add('series');
    setLoadingList(true);
    try {
      const [categories, list] = await Promise.all([
        getSeriesCategories(creds.dns, creds.username, creds.password),
        getSeries(creds.dns, creds.username, creds.password),
      ]);
      setSeriesCats(categories);
      setSeriesItems(prepItems(categories, list));
      setSeriesLoaded(true);
    } catch (e) {
      setError(e.message || 'Falha ao carregar as séries');
    } finally {
      loadingRef.current.delete('series');
      if (loadingRef.current.size === 0) setLoadingList(false);
    }
  }


  function enterSection(next) {
    setError('');
    setHomeNotice('');
    if (next === 'live') {
      setScreen('live');
      loadLive();
      return;
    }
    if (next === 'vod' || next === 'series') {
      setScreen(next);
      if (next === 'vod') loadVod();
      else loadSeriesList();
      return;
    }
    if (next === 'sports') {
      openSportsGuide();
      return;
    }
    if (next === 'change') {
      changePlaylist();
      return;
    }
    setScreen(next);
    if (next === 'fav') {
      loadLive();
    }
  }


  // Sports Guide: abre o ao vivo filtrado pelas categorias de esporte
  // do Xtream. Sem categoria de esporte, mostra mensagem amigável na home.
  async function openSportsGuide() {
    setError('');
    setHomeNotice('');
    let cats = liveCats;
    if (!liveLoaded) {
      const loaded = await loadLive();
      if (loaded) cats = loaded.categories;
    }
    const sportsCat = (cats || []).find((c) => isSportsGroupName(c.category_name));
    if (!sportsCat) {
      setHomeNotice('Nenhuma categoria de esporte na sua lista no momento.');
      return;
    }
    setLiveCatId(String(sportsCat.category_id));
    setLiveSearch('');
    setSelected(null);
    setScreen('live');
  }


  // Trocar playlist: limpa as credenciais e a marca salvas e volta para
  // a tela de login. Na próxima abertura o app não entra sozinho.
  function changePlaylist() {
    AsyncStorage.removeItem(CREDS_KEY).catch(() => {});
    AsyncStorage.removeItem(ACTIVATION_KEY).catch(() => {});
    setCreds(null);
    setUserInfo(null);
    setActivation(null);
    setManualThemeId(null);
    setLiveItems([]);
    setLiveCats([]);
    setLiveLoaded(false);
    setVodItems([]);
    setVodCats([]);
    setVodLoaded(false);
    setSeriesItems([]);
    setSeriesCats([]);
    setSeriesLoaded(false);
    setSelected(null);
    setPassword('');
    setDns('');
    // A URL da lista M3U fica preenchida para facilitar trocar/voltar,
    // mas não entra sozinha na próxima abertura (credencial apagada).
    setScreen('login');
  }


  // Atualizar: recarrega as listas do Xtream (e o Top 10 da semana).
  async function refreshData() {
    setError('');
    setHomeNotice('');
    // Atualizar recarrega também o Top 10 da semana.
    top10LoadedRef.current = false;
    loadTop10();
    if (creds && creds.mode === 'm3u') {
      try {
        await reloadM3u();
        setHomeNotice('Lista atualizada.');
      } catch (e) {
        setError(e.message || 'Falha ao atualizar a lista');
      }
    } else if (creds) {
      setLiveLoaded(false);
      setVodLoaded(false);
      setSeriesLoaded(false);
      await loadLive();
    }
  }

  // EPG (guia) do canal destacado — melhor esforço: o painel pode não
  // devolver guia; nesse caso o painel direito mostra "indisponível".
  const fetchEpg = useCallback(
    async (streamId) => {
      if (!creds || creds.mode === 'm3u') {
        setEpg({ loading: false, current: null, next: null });
        return;
      }
      const mySeq = ++epgSeq.current;
      setEpg({ loading: true, current: null, next: null });
      try {
        const u = new URL(normalizeDns(creds.dns) + '/player_api.php');
        u.searchParams.set('username', creds.username);
        u.searchParams.set('password', creds.password);
        u.searchParams.set('action', 'get_short_epg');
        u.searchParams.set('stream_id', String(streamId));
        u.searchParams.set('limit', '4');
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8000);
        let data;
        try {
          const res = await fetch(u.toString(), { signal: ctrl.signal });
          data = await res.json();
        } finally {
          clearTimeout(t);
        }
        if (mySeq !== epgSeq.current) return;
        const list = Array.isArray(data && data.epg_listings) ? data.epg_listings : [];
        const now = Date.now() / 1000;
        const withTs = list
          .map((l) => ({ ...l, _start: epgTs(l.start_timestamp || l.start), _stop: epgTs(l.stop_timestamp || l.stop) }))
          .filter((l) => l._start > 0)
          .sort((a, b) => a._start - b._start);
        const cur = withTs.find((l) => now >= l._start && now < l._stop) || null;
        const nxt = cur
          ? withTs[withTs.indexOf(cur) + 1] || null
          : withTs.find((l) => l._start > now) || null;
        setEpg({ loading: false, current: cur, next: nxt });
      } catch (e) {
        if (mySeq !== epgSeq.current) return;
        setEpg({ loading: false, current: null, next: null });
      }
    },
    [creds]
  );

  const selectChannel = useCallback(
    (item) => {
      if (!item) return;
      setSelected(item);
      fetchEpg(item.stream_id);
    },
    [fetchEpg]
  );

  // Favoritos: a chave é o stream_id (Xtream).
  function favKey(item) {
    if (!item) return '';
    return item.stream_id ? String(item.stream_id) : '';
  }

  async function toggleFav(item) {
    const id = favKey(item);
    if (!id) return;
    const next = favs.includes(id) ? favs.filter((f) => f !== id) : [...favs, id];
    setFavs(next);
    try {
      await AsyncStorage.setItem(FAVS_KEY, JSON.stringify(next));
    } catch (e) {
      // favorito fica só na memória desta sessão
    }
  }

  // Salva uma configuração (qualidade/formato/legenda) no aparelho.
  function updateSetting(key, value) {
    const next = normalizeSettings({ ...appSettings, [key]: value });
    setAppSettings(next);
    AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next)).catch(() => {});
  }

  // Teste de velocidade da internet (download de arquivo de teste).
  async function runSpeedTest() {
    if (speedTesting) return;
    setSpeedTesting(true);
    setSpeedResult('Medindo…');
    try {
      const mbps = await measureDownloadSpeed();
      setSpeedResult(formatMbps(mbps) + ' — ' + speedVerdict(mbps));
    } catch (e) {
      setSpeedResult('Não deu para medir. Confira a internet e tente de novo.');
    } finally {
      setSpeedTesting(false);
    }
  }

  // Limpar cache: apaga arquivos temporários do app e chaves de cache
  // salvas. NÃO apaga login, favoritos, tema, PIN nem configurações.
  async function clearCache() {
    let removed = 0;
    try {
      if (FileSystem.cacheDirectory) {
        const names = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
        for (const name of names) {
          try {
            await FileSystem.deleteAsync(FileSystem.cacheDirectory + name, { idempotent: true });
            removed += 1;
          } catch (e) {
            // arquivo em uso fica para a próxima
          }
        }
      }
    } catch (e) {
      // sem pasta de cache neste aparelho
    }
    try {
      const keys = await AsyncStorage.getAllKeys();
      const cacheKeys = keys.filter((k) => /cache/i.test(k));
      if (cacheKeys.length) {
        await AsyncStorage.multiRemove(cacheKeys);
        removed += cacheKeys.length;
      }
    } catch (e) {
      // nada salvo para limpar
    }
    setCacheMsg(
      removed
        ? 'Cache limpo (' + removed + (removed === 1 ? ' item removido' : ' itens removidos') + '). Login e favoritos continuam salvos.'
        : 'Cache já estava limpo. Login e favoritos continuam salvos.'
    );
  }

  // Troca o tema na hora (vale para todas as telas) e salva no aparelho.
  // A troca manual vale nesta sessão; na próxima abertura, a marca do
  // app volta a ter prioridade.
  async function applyTheme(id) {
    setThemeId(id);
    setManualThemeId(id);
    setShowThemes(false);
    try {
      await AsyncStorage.setItem(THEME_KEY, id);
    } catch (e) {
      // tema fica só nesta sessão
    }
  }

  // ---- Conteúdo adulto: pedir senha, liberar na sessão, ajustes ----
  // Pede a senha antes de executar `action` (abrir categoria adulta,
  // selecionar/assistir item adulto). Se já liberou nesta sessão, executa
  // na hora, sem pedir de novo.
  function requestAdultUnlock(title, action) {
    if (adultUnlocked) {
      action();
      return;
    }
    pendingAdultAction.current = action;
    setPinInput('');
    setPinError('');
    setPinModal({ title });
  }

  function confirmPin() {
    if (pinInput === adultPin) {
      setAdultUnlocked(true);
      const action = pendingAdultAction.current;
      pendingAdultAction.current = null;
      setPinModal(null);
      setPinInput('');
      setPinError('');
      if (action) action();
    } else {
      setPinError('Senha incorreta. Tente de novo.');
    }
  }

  // Abrir uma categoria: adulta e travada pede a senha antes.
  function openCategory(cat, setCat) {
    if (catIsAdult(cat) && !adultUnlocked) {
      requestAdultUnlock('Conteúdo adulto. Digite a senha para abrir esta categoria.', () => setCat(cat.category_id));
    } else {
      setCat(cat.category_id);
    }
  }

  // Mostrar/esconder as categorias adultas (salvo no aparelho). Ao
  // esconder, limpa a categoria selecionada para não ficar lista vazia.
  async function toggleShowAdult() {
    const next = !showAdult;
    setShowAdult(next);
    if (!next) {
      setLiveCatId('');
      setVodCatId('');
      setSeriesCatId('');
      setSelected(null);
    }
    try {
      await AsyncStorage.setItem(SHOW_ADULT_KEY, next ? '1' : '0');
    } catch (e) {
      // ajuste fica só nesta sessão
    }
  }

  function saveNewPin() {
    if (pinCurrent !== adultPin) {
      setPinChangeMsg('Senha atual incorreta.');
      return;
    }
    if (!pinNew || pinNew.length < 4) {
      setPinChangeMsg('A nova senha precisa ter pelo menos 4 caracteres.');
      return;
    }
    setAdultPin(pinNew);
    AsyncStorage.setItem(ADULT_PIN_KEY, pinNew).catch(() => {});
    setPinChangeOpen(false);
    setPinCurrent('');
    setPinNew('');
    setPinChangeMsg('');
  }

  function logout() {
    AsyncStorage.removeItem(CREDS_KEY);
    AsyncStorage.removeItem(ACTIVATION_KEY);
    setCreds(null);
    setUserInfo(null);
    setActivation(null);
    setManualThemeId(null);
    setLiveItems([]);
    setLiveCats([]);
    setLiveLoaded(false);
    setVodItems([]);
    setVodCats([]);
    setVodLoaded(false);
    setSeriesItems([]);
    setSeriesCats([]);
    setSeriesLoaded(false);
    setSelected(null);
    setPassword('');
    setDns('');
    setAdultUnlocked(false);
    setHomeNotice('');
    setScreen('login');
  }


  function playLive(item) {
    setIsTs(!!(item.directUrl && /\.ts(\?|$)/i.test(item.directUrl)));
    setPlayerReturn('live');
    setPlaying({
      url: item.directUrl || liveStreamUrl(creds.dns, creds.username, creds.password, item.stream_id, false),
      directUrl: item.directUrl || '',
      title: item.name,
      live: true,
      streamId: item.stream_id,
    });
    setScreen('player');
  }

  function playVod(item) {
    setPlayerReturn('vod');
    setPlaying({
      url: item.directUrl || vodStreamUrl(creds.dns, creds.username, creds.password, item.stream_id, item.container_extension),
      title: item.name,
      live: false,
    });
    setScreen('player');
  }

  async function openSeries(item) {
    if (item.m3uEpisodes) {
      // Série da lista M3U: episódios já agrupados, sem buscar nada.
      setSeriesDetail({ info: { info: {}, episodes: item.m3uEpisodes }, series: item });
      setScreen('episodes');
      return;
    }
    setLoadingSeries(true);
    setError('');
    try {
      const info = await getSeriesInfo(creds.dns, creds.username, creds.password, item.series_id);
      setSeriesDetail({ info, series: item });
      setScreen('episodes');
    } catch (e) {
      setError(e.message || 'Falha ao abrir a série');
    } finally {
      setLoadingSeries(false);
    }
  }

  function playEpisode(ep) {
    setPlayerReturn('episodes');
    setPlaying({
      url: ep.directUrl || seriesEpisodeUrl(creds.dns, creds.username, creds.password, ep.id, ep.container_extension),
      title: `${seriesDetail.series.name} — ${ep.title || 'Episódio ' + ep.episode_num}`,
      live: false,
    });
    setScreen('player');
  }

  // ---- filtros locais (categoria + busca) ----
  const liveFiltered = useMemo(() => {
    const q = liveSearch.trim().toLowerCase();
    let list = liveItems;
    if (!showAdult) list = list.filter((it) => !itemIsAdult(it, liveCats));
    if (q) {
      list = list.filter((it) => (it._q || (it.name || '').toLowerCase()).includes(q));
    } else if (liveCatId === '__fav') {
      const favSet = new Set(favs.map(String));
      list = list.filter((it) => favSet.has(String(it.stream_id)));
    } else if (liveCatId) {
      list = list.filter((it) => String(it.category_id) === String(liveCatId));
    }
    return list;
  }, [liveItems, liveCatId, liveSearch, favs, showAdult, liveCats]);

  const vodFiltered = useMemo(() => {
    const q = vodSearch.trim().toLowerCase();
    let list = vodItems;
    if (!showAdult) list = list.filter((it) => !itemIsAdult(it, vodCats));
    if (q) {
      list = list.filter((it) => (it._q || (it.name || '').toLowerCase()).includes(q));
    } else if (vodCatId) {
      list = list.filter((it) => String(it.category_id) === String(vodCatId));
    }
    return list;
  }, [vodItems, vodCatId, vodSearch, showAdult, vodCats]);

  const seriesFiltered = useMemo(() => {
    const q = seriesSearch.trim().toLowerCase();
    let list = seriesItems;
    if (!showAdult) list = list.filter((it) => !itemIsAdult(it, seriesCats));
    if (q) {
      list = list.filter((it) => (it._q || (it.name || '').toLowerCase()).includes(q));
    } else if (seriesCatId) {
      list = list.filter((it) => String(it.category_id) === String(seriesCatId));
    }
    return list;
  }, [seriesItems, seriesCatId, seriesSearch, showAdult, seriesCats]);

  const favChannels = useMemo(() => {
    if (!favs.length) return [];
    const favSet = new Set(favs.map(String));
    return liveItems.filter(
      (it) => favSet.has(String(it.stream_id)) && (showAdult || !itemIsAdult(it, liveCats))
    );
  }, [liveItems, favs, showAdult, liveCats]);


  const liveCatCounts = useMemo(() => {
    const m = {};
    liveItems.forEach((it) => {
      if (!showAdult && itemIsAdult(it, liveCats)) return;
      const k = String(it.category_id);
      m[k] = (m[k] || 0) + 1;
    });
    return m;
  }, [liveItems, showAdult, liveCats]);

  // Total de canais visíveis (sem os adultos escondidos) — usado no
  // contador "Todas" da coluna de categorias.
  const visibleLiveTotal = useMemo(
    () => liveItems.filter((it) => showAdult || !itemIsAdult(it, liveCats)).length,
    [liveItems, showAdult, liveCats]
  );

  // Categorias visíveis: com o ajuste desligado (padrão), as adultas nem
  // aparecem nas listas de TV ao vivo, filmes e séries.
  const visibleLiveCats = useMemo(
    () => (showAdult ? liveCats : liveCats.filter((c) => !catIsAdult(c))),
    [liveCats, showAdult]
  );
  const visibleVodCats = useMemo(
    () => (showAdult ? vodCats : vodCats.filter((c) => !catIsAdult(c))),
    [vodCats, showAdult]
  );
  const visibleSeriesCats = useMemo(
    () => (showAdult ? seriesCats : seriesCats.filter((c) => !catIsAdult(c))),
    [seriesCats, showAdult]
  );

  // Mantém sempre um canal destacado no painel direito. Quando o
  // conteúdo adulto está travado, nunca destaca um canal adulto.
  useEffect(() => {
    if (screen !== 'live') return;
    if (!liveFiltered.length) return;
    if (selected && liveFiltered.some((it) => String(it.stream_id) === String(selected.stream_id))) return;
    const first = liveFiltered.find((it) => adultUnlocked || !itemIsAdult(it, liveCats)) || null;
    if (first) selectChannel(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveFiltered, screen]);

  const episodesBySeason = useMemo(() => {
    if (!seriesDetail) return [];
    const eps = seriesDetail.info.episodes || {};
    return Object.keys(eps)
      .sort((a, b) => Number(a) - Number(b))
      .map((season) => ({ season, list: eps[season] }));
  }, [seriesDetail]);

  // Na tela inicial mostra a validade da conta (Xtream).
  const validity =
    creds && creds.mode === 'm3u'
      ? `Lista M3U${userInfo && userInfo.m3uTotal ? ` • ${userInfo.m3uTotal} itens` : ''}`
      : userInfo && userInfo.exp_date
        ? `Validade da lista: ${fmtExp(userInfo.exp_date)}`
        : 'IPTV';
  const userLine = userInfo && userInfo.username ? ` • ${userInfo.username}` : '';

  // Seletor dos 3 temas (nome + prévia das cores). Aparece na tela de
  // login e na tela inicial; a troca aplica na hora em todas as telas.
  function ThemeRow() {
    return (
      <View style={styles.themeRow}>
        {THEMES.map((t) => {
          const active = t.id === themeId;
          return (
            <TvTouchable
              key={t.id}
              style={[styles.themeCard, active && styles.themeCardActive]}
              onPress={() => applyTheme(t.id)}
            >
              <View style={styles.themeSwatches}>
                <View style={[styles.themeDot, { backgroundColor: t.colors.navyDark }]} />
                <View style={[styles.themeDot, { backgroundColor: t.colors.card }]} />
                <View style={[styles.themeDot, { backgroundColor: t.colors.gold }]} />
              </View>
              <Text style={[styles.themeName, active && styles.themeNameActive]}>{t.name}</Text>
              {active ? <Text style={styles.themeCheck}>✓ Escolhido</Text> : null}
            </TvTouchable>
          );
        })}
      </View>
    );
  }

  // Ajustes do conteúdo adulto (tela inicial, abaixo do seletor de
  // temas): mostrar/esconder as categorias adultas e trocar a senha.
  function AdultSettings() {
    return (
      <View style={styles.adultBox}>
        <Text style={styles.adultTitle}>🔒 Conteúdo adulto</Text>
        <View style={styles.adultRow}>
          <Text style={styles.adultLabel}>Mostrar categorias adultas</Text>
          <TvTouchable
            style={[styles.adultToggle, showAdult && styles.adultToggleOn]}
            onPress={toggleShowAdult}
          >
            <Text style={[styles.adultToggleText, showAdult && styles.adultToggleTextOn]}>
              {showAdult ? 'Mostrar' : 'Escondidas'}
            </Text>
          </TvTouchable>
        </View>
        <Text style={styles.adultHint}>
          Quando escondidas, as categorias adultas nem aparecem nas listas. Para abrir uma categoria
          adulta ou assistir, o app pede a senha.
        </Text>
        <TvTouchable
          style={styles.adultBtn}
          onPress={() => {
            setPinCurrent('');
            setPinNew('');
            setPinChangeMsg('');
            setPinChangeOpen(true);
          }}
        >
          <Text style={styles.adultBtnText}>Trocar senha do conteúdo adulto</Text>
        </TvTouchable>
      </View>
    );
  }

  // Linha de opções das Configurações (botões focáveis no controle).
  function OptionRow({ title, options, value, onPick }) {
    return (
      <View style={styles.settingsBox}>
        <Text style={styles.settingsTitle}>{title}</Text>
        <View style={styles.optionRow}>
          {options.map((o) => (
            <TvTouchable
              key={o.id}
              style={[styles.optionBtn, value === o.id && styles.optionBtnActive]}
              onPress={() => onPick(o.id)}
            >
              <Text style={[styles.optionBtnText, value === o.id && styles.optionBtnTextActive]}>
                {o.label}
              </Text>
            </TvTouchable>
          ))}
        </View>
        <Text style={styles.settingsHint}>
          {(options.find((o) => o.id === value) || {}).hint || ''}
        </Text>
      </View>
    );
  }

  // Configurações completas (tela cheia, rolável, D-pad): qualidade,
  // formato da tela, legenda, PIN adulto, limpar cache, teste de
  // velocidade e tema. Tudo salvo no aparelho.
  function SettingsPanel() {
    return (
      <View style={styles.settingsOverlay}>
        <View style={styles.settingsHead}>
          <Text style={styles.settingsHeadTitle}>⚙ Configurações</Text>
          <TvTouchable style={styles.settingsClose} onPress={() => setShowThemes(false)}>
            <Text style={styles.settingsCloseText}>✕ Fechar</Text>
          </TvTouchable>
        </View>
        <ScrollView contentContainerStyle={styles.settingsScroll}>
          <OptionRow
            title="🎞 Qualidade do vídeo"
            options={QUALITY_OPTIONS}
            value={appSettings.quality}
            onPick={(v) => updateSetting('quality', v)}
          />
          <OptionRow
            title="🖥 Formato da tela"
            options={ASPECT_OPTIONS}
            value={appSettings.aspect}
            onPick={(v) => updateSetting('aspect', v)}
          />
          <OptionRow
            title="💬 Legenda"
            options={SUBTITLE_OPTIONS}
            value={appSettings.subtitles}
            onPick={(v) => updateSetting('subtitles', v)}
          />
          <View style={styles.settingsBox}>
            <Text style={styles.settingsTitle}>🎨 Tema do app</Text>
            <ThemeRow />
          </View>
          <AdultSettings />
          <View style={styles.settingsBox}>
            <Text style={styles.settingsTitle}>🚀 Teste de velocidade da internet</Text>
            <TvTouchable
              style={[styles.settingsBtn, speedTesting && styles.btnDisabled]}
              disabled={speedTesting}
              onPress={runSpeedTest}
            >
              {speedTesting ? (
                <ActivityIndicator color={NAVY} />
              ) : (
                <Text style={styles.settingsBtnText}>Testar velocidade</Text>
              )}
            </TvTouchable>
            {speedResult ? <Text style={styles.settingsHint}>{speedResult}</Text> : null}
          </View>
          <View style={styles.settingsBox}>
            <Text style={styles.settingsTitle}>🧹 Cache do aplicativo</Text>
            <TvTouchable style={styles.settingsBtn} onPress={clearCache}>
              <Text style={styles.settingsBtnText}>Limpar cache</Text>
            </TvTouchable>
            {cacheMsg ? <Text style={styles.settingsHint}>{cacheMsg}</Text> : null}
          </View>
          <Text style={styles.settingsVersion}>
            {APP_NAME} • versão {APP_VERSION} • PIN adulto padrão 0000 (troque acima){'\n'}© 2026 Norte Coders. Todos os direitos reservados.
          </Text>
        </ScrollView>
      </View>
    );
  }

  // Modais de senha (desbloqueio e troca de senha). O Modal do React
  // Native abre por cima de qualquer tela; o JSX fica montado nas telas
  // de conteúdo e na inicial (inserido como {pinModals}).
  const pinModals = (
    <>
      <Modal
        visible={!!pinModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setPinModal(null);
          setPinInput('');
          setPinError('');
        }}
      >
        <View style={styles.pinOverlay}>
          <View style={styles.pinCard}>
            <Text style={styles.pinTitle}>🔒 Conteúdo adulto</Text>
            <Text style={styles.pinText}>{pinModal ? pinModal.title : ''}</Text>
            <TvInput
              style={[styles.input, { marginTop: 16 }]}
              value={pinInput}
              onChangeText={(t) => {
                setPinInput(t);
                setPinError('');
              }}
              placeholder="Digite a senha"
              placeholderTextColor={MUTED}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
            />
            {pinError ? <Text style={styles.pinError}>{pinError}</Text> : null}
            <View style={styles.pinBtns}>
              <TvTouchable
                style={[styles.pinBtn, styles.pinBtnCancel]}
                onPress={() => {
                  setPinModal(null);
                  setPinInput('');
                  setPinError('');
                }}
              >
                <Text style={styles.pinBtnText}>Cancelar</Text>
              </TvTouchable>
              <TvTouchable style={[styles.pinBtn, styles.pinBtnOk]} onPress={confirmPin}>
                <Text style={[styles.pinBtnText, styles.pinBtnOkText]}>Confirmar</Text>
              </TvTouchable>
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        visible={pinChangeOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPinChangeOpen(false)}
      >
        <View style={styles.pinOverlay}>
          <View style={styles.pinCard}>
            <Text style={styles.pinTitle}>Trocar senha do conteúdo adulto</Text>
            <Text style={styles.pinText}>Digite a senha atual e a nova senha (mínimo 4 caracteres).</Text>
            <TvInput
              style={[styles.input, { marginTop: 16 }]}
              value={pinCurrent}
              onChangeText={(t) => {
                setPinCurrent(t);
                setPinChangeMsg('');
              }}
              placeholder="Senha atual"
              placeholderTextColor={MUTED}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TvInput
              style={[styles.input, { marginTop: 12 }]}
              value={pinNew}
              onChangeText={(t) => {
                setPinNew(t);
                setPinChangeMsg('');
              }}
              placeholder="Nova senha"
              placeholderTextColor={MUTED}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            {pinChangeMsg ? <Text style={styles.pinError}>{pinChangeMsg}</Text> : null}
            <View style={styles.pinBtns}>
              <TvTouchable
                style={[styles.pinBtn, styles.pinBtnCancel]}
                onPress={() => setPinChangeOpen(false)}
              >
                <Text style={styles.pinBtnText}>Cancelar</Text>
              </TvTouchable>
              <TvTouchable style={[styles.pinBtn, styles.pinBtnOk]} onPress={saveNewPin}>
                <Text style={[styles.pinBtnText, styles.pinBtnOkText]}>Salvar</Text>
              </TvTouchable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );


  if (booting) {
    return (
      <SafeAreaView style={[styles.container, styles.center]}>
        <ActivityIndicator size="large" color={GOLD} />
        <Text style={styles.bootText}>{APP_NAME}</Text>
        {m3uProgress != null ? (
          <Text style={styles.bootText}>Carregando lista... {m3uProgress}%</Text>
        ) : null}
      </SafeAreaView>
    );
  }

  if (screen === 'player' && playing) {
    return (
      <SafeAreaView style={styles.playerContainer}>
        <StatusBar hidden />
        <PlayerScreen
          url={playing.url}
          title={playing.title}
          isTs={isTs}
          styles={styles}
          settings={appSettings}
          onBack={() => setScreen(playerReturn || 'home')}
          onToggleTs={
            playing.live && creds
              ? () => {
                  const nextTs = !isTs;
                  setIsTs(nextTs);
                  if (playing.directUrl) {
                    // Lista M3U: troca .m3u8 <-> .ts no próprio link.
                    const swapped = nextTs
                      ? playing.directUrl.replace(/\.m3u8(\?|$)/i, '.ts$1')
                      : playing.directUrl.replace(/\.ts(\?|$)/i, '.m3u8$1');
                    setPlaying({ ...playing, url: swapped, directUrl: swapped });
                  } else {
                    setPlaying({
                      ...playing,
                      url: liveStreamUrl(creds.dns, creds.username, creds.password, playing.streamId, nextTs),
                    });
                  }
                }
              : null
          }
        />
      </SafeAreaView>
    );
  }

  if (screen === 'episodes' && seriesDetail) {
    const info = seriesDetail.info.info || {};
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        {pinModals}
        <HeaderBar styles={styles} appName={APP_NAME} validity={validity} userLine={userLine} muted={MUTED} onLogout={logout} title="Séries" backLabel="Séries" onBack={() => setScreen('series')} />
        {loadingSeries ? (
          <ActivityIndicator size="large" color={GOLD} style={{ marginTop: 40 }} />
        ) : (
          <View style={styles.episodesBody}>
            <View style={styles.episodesLeft}>
              <Poster uri={seriesDetail.series.cover} label={seriesDetail.series.name} style={styles.epPoster} styles={styles} />
              <Text style={styles.epTitle} numberOfLines={2}>
                {seriesDetail.series.name}
              </Text>
              {seriesDetail.series.rating ? <Text style={styles.epMeta}>★ {seriesDetail.series.rating}</Text> : null}
              {seriesDetail.series.year ? <Text style={styles.epMeta}>{seriesDetail.series.year}</Text> : null}
              {info.plot ? <Text style={styles.plot}>{info.plot}</Text> : null}
            </View>
            <ScrollView style={styles.episodesRight}>
              {episodesBySeason.length === 0 && <Text style={styles.empty}>Nenhum episódio encontrado.</Text>}
              {episodesBySeason.map(({ season, list }) => (
                <View key={season}>
                  <Text style={styles.seasonTitle}>Temporada {season}</Text>
                  {list.map((ep) => (
                    <TvTouchable
                      key={ep.id}
                      style={styles.epRow}
                      onPress={() => {
                        if (itemIsAdult(seriesDetail.series, seriesCats) && !adultUnlocked) {
                          requestAdultUnlock('Conteúdo adulto. Digite a senha para assistir.', () => playEpisode(ep));
                          return;
                        }
                        playEpisode(ep);
                      }}
                    >
                      <View style={styles.epPlay}>
                        <Text style={styles.epPlayText}>▶</Text>
                      </View>
                      <View style={styles.rowText}>
                        <Text style={styles.rowName} numberOfLines={1}>
                          {ep.title || 'Episódio ' + ep.episode_num}
                        </Text>
                        <Text style={styles.rowSub}>Episódio {ep.episode_num}</Text>
                      </View>
                    </TvTouchable>
                  ))}
                </View>
              ))}
            </ScrollView>
          </View>
        )}
      </SafeAreaView>
    );
  }


  if (screen === 'login') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        <ScrollView contentContainerStyle={styles.loginWrap}>
          <View style={styles.loginCard}>
            <View style={styles.loginBrand}>
            {theme.logo && !logoBroken ? (
              <Image
                source={theme.logo}
                style={styles.logoImg}
                resizeMode="contain"
                onError={() => setLogoBroken(true)}
              />
            ) : null}
            <Text style={styles.logoText}>{APP_NAME}</Text>
            <Text style={styles.loginSub}>
              {loginMode === 'm3u'
                ? 'Cole a URL da sua lista M3U para assistir'
                : 'Digite usuário, senha e DNS para assistir'}
            </Text>
            {displayWhatsapp ? (
              <TvTouchable
                style={styles.whatsappBtn}
                onPress={() =>
                  Linking.openURL('https://wa.me/' + displayWhatsapp).catch(() => {})
                }
              >
                <Text style={styles.whatsappBtnText}>
                  Contate o revendedor para obter seu acesso
                </Text>
                <Text style={styles.whatsappNumber}>
                  {'WhatsApp: ' + formatWhatsapp(displayWhatsapp)}
                </Text>
              </TvTouchable>
            ) : (
              <Text style={styles.whatsappOnlyText}>
                Contate o revendedor para obter seu acesso
              </Text>
            )}
            <TvTouchable onPress={() => setShowThemes(!showThemes)} style={styles.themeLink}>
              <Text style={styles.themeLinkText}>🎨 Mudar tema do app</Text>
            </TvTouchable>
            {showThemes ? <ThemeRow /> : null}
            <Text style={styles.loginNote}>
              Seus dados ficam salvos só no seu celular. Nenhuma senha fica no aplicativo.
            </Text>
            <Text style={styles.loginNote}>© 2026 Norte Coders. Todos os direitos reservados.</Text>
            </View>
            <View style={styles.loginForm}>
            <View style={styles.modeRow}>
              <TvTouchable
                style={[styles.modeBtn, loginMode === 'xtream' && styles.modeBtnActive]}
                onPress={() => { setLoginMode('xtream'); setError(''); }}
              >
                <Text style={[styles.modeBtnText, loginMode === 'xtream' && styles.modeBtnTextActive]}>
                  Usuário e senha
                </Text>
              </TvTouchable>
              <TvTouchable
                style={[styles.modeBtn, loginMode === 'm3u' && styles.modeBtnActive]}
                onPress={() => { setLoginMode('m3u'); setError(''); }}
              >
                <Text style={[styles.modeBtnText, loginMode === 'm3u' && styles.modeBtnTextActive]}>
                  Lista M3U
                </Text>
              </TvTouchable>
            </View>

            {loginMode === 'm3u' ? (
              <>
                <Text style={styles.label}>Nome da lista (opcional)</Text>
                <TvInput
                  style={styles.input}
                  value={m3uName}
                  onChangeText={setM3uName}
                  placeholder="ex.: Minha lista"
                  placeholderTextColor={MUTED}
                  autoCorrect={false}
                />
                <Text style={styles.label}>URL da lista M3U</Text>
                <TvInput
                  style={styles.input}
                  value={m3uUrl}
                  onChangeText={setM3uUrl}
                  placeholder="http://servidor:8080/get.php?username=...&password=...&type=m3u_plus"
                  placeholderTextColor={MUTED}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
                <TvTouchable
                  style={styles.pasteBtn}
                  onPress={async () => {
                    try {
                      const txt = await Clipboard.getStringAsync();
                      if (txt && txt.trim()) {
                        setM3uUrl(txt.trim());
                        setError('');
                      } else {
                        setError('Nada copiado. Copie o link da lista e toque em Colar URL.');
                      }
                    } catch (e) {
                      setError('Não deu para colar. Cole o link no campo acima.');
                    }
                  }}
                >
                  <Text style={styles.pasteBtnText}>📋 Colar URL da lista</Text>
                </TvTouchable>
                <Text style={styles.loginNote}>
                  A lista fica salva neste aparelho e entra sozinha na próxima abertura.
                </Text>
              </>
            ) : (
              <>
            <Text style={styles.label}>Usuário</Text>
            <TvInput
              style={styles.input}
              value={username}
              onChangeText={setUsername}
              placeholder="seu usuário"
              placeholderTextColor={MUTED}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Text style={styles.label}>Senha</Text>
            <TvInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="sua senha"
              placeholderTextColor={MUTED}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Text style={styles.label}>DNS</Text>
            <TvInput
              style={styles.input}
              value={dns}
              onChangeText={setDns}
              placeholder="http://seupainel.com:8080"
              placeholderTextColor={MUTED}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />

              </>
            )}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <TvTouchable
              style={[styles.btn, busy && styles.btnDisabled]}
              disabled={busy}
              onPress={() => {
                if (loginMode === 'm3u') {
                  if (!m3uUrl.trim()) {
                    setError('Cole a URL da lista M3U.');
                    return;
                  }
                  doM3uLogin(m3uUrl, m3uName, false).catch(() => {});
                  return;
                }
                if (!username.trim() || !password || !dns.trim()) {
                  setError('Preencha usuário, senha e DNS.');
                  return;
                }
                doLogin(username, password, dns, false).catch(() => {});
              }}
            >
              {busy ? (
                <Text style={styles.btnText}>
                  {m3uProgress != null ? `CARREGANDO LISTA... ${m3uProgress}%` : 'CARREGANDO...'}
                </Text>
              ) : (
                <Text style={styles.btnText}>{loginMode === 'm3u' ? 'CARREGAR LISTA' : 'ENTRAR'}</Text>
              )}
            </TvTouchable>
            </View>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }


  // ---- TELA INICIAL (estilo IBO Player: Live grande à esquerda,
  // grade Movies/Series/Sports Guide/Change Playlist, banner de filme
  // em destaque à direita, botões pequenos embaixo do banner) ----
  if (screen === 'home') {
    const liveSub = liveLoaded ? `${liveItems.length} canais` : 'Canais ao vivo';
    const vodSub = vodLoaded ? `${vodItems.length} filmes` : 'Filmes e cinema';
    const seriesSub = seriesLoaded ? `${seriesItems.length} séries` : 'Séries completas';
    // Banner da home: o carrossel automático do Top 10 (TMDB). Sem
    // Top 10, a área some como antes (o painel não tem mais banner).
    const showTop10 = false; // banner automatico desligado (pedido)
    const currentTop = showTop10 ? top10[top10Idx % top10.length] : null;
    const hasBannerArea = showTop10;
    // Amarras do foco do controle remoto na home (as tags só existem
    // depois que a home monta; sem elas vale o foco espacial padrão).
    const ft = homeFocusTags || {};
    // Botões pequenos debaixo do banner (ou no rodapé, quando não há
    // banner): configurações, atualizar, favoritos, replay e sair.
    const homeActions = (
      <View style={styles.homeActions}>
        <TvTouchable
          ref={firstActionRef}
          style={styles.homeActionBtn}
          onPress={() => setShowThemes(!showThemes)}
          nextFocusLeft={hasBannerArea ? ft.change : undefined}
          nextFocusUp={hasBannerArea ? ft.change : undefined}
        >
          <Text style={styles.homeActionIcon}>⚙</Text>
          <Text style={styles.homeActionText}>Configurações</Text>
        </TvTouchable>
        <TvTouchable style={styles.homeActionBtn} onPress={refreshData}>
          <Text style={styles.homeActionIcon}>↻</Text>
          <Text style={styles.homeActionText}>Recarregar</Text>
        </TvTouchable>
        <TvTouchable style={styles.homeActionBtn} onPress={() => enterSection('fav')}>
          <Text style={styles.homeActionIcon}>★</Text>
          <Text style={styles.homeActionText}>Favoritos{favs.length ? ` (${favs.length})` : ''}</Text>
        </TvTouchable>
        <TvTouchable style={styles.homeActionBtn} onPress={() => enterSection('replay')}>
          <Text style={styles.homeActionIcon}>↺</Text>
          <Text style={styles.homeActionText}>Replay</Text>
        </TvTouchable>
        <TvTouchable style={styles.homeActionBtn} onPress={logout}>
          <Text style={styles.homeActionIcon}>⏻</Text>
          <Text style={styles.homeActionText}>Sair</Text>
        </TvTouchable>
      </View>
    );
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        {pinModals}
        <View style={styles.homeHeader}>
          {theme.logo && !logoBroken ? (
            <Image
              source={theme.logo}
              style={styles.homeLogo}
              resizeMode="contain"
              onError={() => setLogoBroken(true)}
            />
          ) : (
            <Text style={styles.homeBrandText}>{APP_NAME}</Text>
          )}
          <View style={styles.homeValidity}>
            <Text style={styles.headerSub}>
              {validity}
              {userLine}
            </Text>
            <Text style={styles.versionText}>v{APP_VERSION} • © 2026 Norte Coders</Text>
          </View>
        </View>
        {showThemes ? <SettingsPanel /> : null}
        {error ? <Text style={[styles.error, { marginHorizontal: 16 }]}>{error}</Text> : null}
        {homeNotice ? (
          <View style={styles.noticeBox}>
            <Text style={styles.noticeText}>{homeNotice}</Text>
          </View>
        ) : null}
        <View style={styles.homeBody}>
          <View style={styles.homeLeft}>
            <TvTouchable
              ref={liveTileRef}
              style={styles.liveTile}
              onPress={() => enterSection('live')}
              hasTVPreferredFocus
              nextFocusRight={ft.movies}
            >
              <Text style={styles.liveTileIcon}>▶</Text>
              <Text style={styles.liveTileLabel}>TV ao vivo</Text>
              <Text style={styles.tileSub} numberOfLines={1}>
                {liveSub}
              </Text>
            </TvTouchable>
            <View style={styles.homeGrid}>
              <TvTouchable
                ref={moviesTileRef}
                style={styles.miniTile}
                onPress={() => enterSection('vod')}
                nextFocusLeft={ft.live}
                nextFocusRight={ft.series}
                nextFocusDown={ft.sports}
              >
                <Text style={styles.miniTileIcon}>▦</Text>
                <Text style={styles.miniTileLabel}>Filmes</Text>
                <Text style={styles.tileSub} numberOfLines={1}>
                  {vodSub}
                </Text>
              </TvTouchable>
              <TvTouchable
                ref={seriesTileRef}
                style={styles.miniTile}
                onPress={() => enterSection('series')}
                nextFocusLeft={ft.movies}
                nextFocusDown={ft.change}
              >
                <Text style={styles.miniTileIcon}>▤</Text>
                <Text style={styles.miniTileLabel}>Séries</Text>
                <Text style={styles.tileSub} numberOfLines={1}>
                  {seriesSub}
                </Text>
              </TvTouchable>
              <TvTouchable
                ref={sportsTileRef}
                style={styles.miniTile}
                onPress={() => enterSection('sports')}
                nextFocusUp={ft.movies}
                nextFocusRight={ft.change}
              >
                <Text style={styles.miniTileIcon}>⚽</Text>
                <Text style={styles.miniTileLabel}>Guia de Esportes</Text>
                <Text style={styles.tileSub} numberOfLines={1}>
                  Canais de esporte
                </Text>
              </TvTouchable>
              <TvTouchable
                ref={changeTileRef}
                style={styles.miniTile}
                onPress={() => enterSection('change')}
                nextFocusLeft={ft.sports}
                nextFocusUp={ft.series}
                nextFocusRight={showTop10 ? ft.banner : undefined}
              >
                <Text style={styles.miniTileIcon}>⇄</Text>
                <Text style={styles.miniTileLabel}>Trocar Playlist</Text>
                <Text style={styles.tileSub} numberOfLines={1}>
                  Trocar de login
                </Text>
              </TvTouchable>
            </View>
          </View>
          {hasBannerArea ? (
            <View style={styles.homeRight}>
              {showTop10 && currentTop ? (
                <View style={styles.bannerWrap}>
                  <TvTouchable
                    ref={bannerRef}
                    style={styles.bannerTouch}
                    onPress={() => setTop10Detail(currentTop)}
                    nextFocusLeft={ft.bannerPrev}
                    nextFocusRight={ft.bannerNext}
                    nextFocusDown={ft.firstAction}
                  >
                    <Image
                      source={{ uri: currentTop.backdrop || currentTop.poster }}
                      style={styles.bannerImg}
                      resizeMode="cover"
                    />
                    <View style={styles.top10Badge}>
                      <Text style={styles.top10BadgeText}>
                        TOP 10 DA SEMANA • #{top10Idx + 1}
                      </Text>
                    </View>
                    <View style={styles.bannerTitleBox}>
                      <Text style={styles.bannerTitle} numberOfLines={2}>
                        {currentTop.title}
                      </Text>
                      <Text style={styles.top10Sub} numberOfLines={1}>
                        {currentTop.mediaType === 'tv' ? 'Série' : 'Filme'}
                        {currentTop.year ? ` • ${currentTop.year}` : ''}
                        {currentTop.rating != null ? ` • ★ ${currentTop.rating.toFixed(1)}` : ''}
                      </Text>
                    </View>
                  </TvTouchable>
                  <TvTouchable
                    ref={bannerPrevRef}
                    style={[styles.bannerArrow, styles.bannerArrowLeft]}
                    onPress={top10Prev}
                    nextFocusRight={ft.banner}
                  >
                    <Text style={styles.bannerArrowText}>‹</Text>
                  </TvTouchable>
                  <TvTouchable
                    ref={bannerNextRef}
                    style={[styles.bannerArrow, styles.bannerArrowRight]}
                    onPress={top10Next}
                    nextFocusLeft={ft.banner}
                  >
                    <Text style={styles.bannerArrowText}>›</Text>
                  </TvTouchable>
                  <View style={styles.top10Dots}>
                    {top10.map((_, i) => (
                      <View key={i} style={[styles.top10Dot, i === top10Idx && styles.top10DotActive]} />
                    ))}
                  </View>
                </View>
              ) : null}
              {homeActions}
            </View>
          ) : null}
        </View>
        {!hasBannerArea ? homeActions : null}
        <Modal
          visible={!!top10Detail}
          transparent
          animationType="fade"
          onRequestClose={() => setTop10Detail(null)}
        >
          <View style={styles.pinOverlay}>
            <View style={[styles.pinCard, styles.top10Card]}>
              {top10Detail && top10Detail.poster ? (
                <Image source={{ uri: top10Detail.poster }} style={styles.top10Poster} resizeMode="cover" />
              ) : null}
              <Text style={styles.top10DetailTitle}>{top10Detail ? top10Detail.title : ''}</Text>
              <Text style={styles.top10DetailMeta}>
                {top10Detail ? (top10Detail.mediaType === 'tv' ? 'Série' : 'Filme') : ''}
                {top10Detail && top10Detail.year ? ` • ${top10Detail.year}` : ''}
                {top10Detail && top10Detail.rating != null ? ` • ★ ${top10Detail.rating.toFixed(1)}/10` : ''}
              </Text>
              <ScrollView style={styles.top10OverviewWrap}>
                <Text style={styles.top10Overview}>
                  {top10Detail ? top10Detail.overview || 'Sem sinopse disponível.' : ''}
                </Text>
              </ScrollView>
              <TvTouchable
                style={[styles.pinBtn, styles.pinBtnOk, { alignSelf: 'stretch', marginTop: 14 }]}
                onPress={() => setTop10Detail(null)}
              >
                <Text style={[styles.pinBtnText, styles.pinBtnOkText]}>Fechar</Text>
              </TvTouchable>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    );
  }

  // ---- TV AO VIVO: categorias | canais | arte + EPG ----
  if (screen === 'live') {
    const isFav = selected ? favs.includes(String(selected.stream_id)) : false;
    const selCat = liveCats.find((c) => String(c.category_id) === String(selected && selected.category_id));
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        {pinModals}
        <HeaderBar styles={styles} appName={APP_NAME} validity={validity} userLine={userLine} muted={MUTED} onLogout={logout}
          title="TV ao Vivo"
          onBack={() => setScreen('home')}
          search={liveSearch}
          setSearch={setLiveSearch}
          searchPlaceholder="Buscar canal..."
        />
        {error ? <Text style={[styles.error, { marginHorizontal: 16 }]}>{error}</Text> : null}
        {loadingList ? (
          <ActivityIndicator size="large" color={GOLD} style={{ marginTop: 40 }} />
        ) : (
          <View style={styles.threeCol}>
            <CatColumn styles={styles} visibleLiveTotal={visibleLiveTotal} favsCount={favs.length} liveCatCounts={liveCatCounts} onOpenCategory={openCategory} cats={visibleLiveCats} catId={liveCatId} setCatId={setLiveCatId} counts showFavs />
            <View style={styles.midCol}>
              <Text style={styles.colTitle}>
                CANAIS{liveFiltered.length ? ` (${liveFiltered.length})` : ''}
              </Text>
              <FlatList
                data={liveFiltered}
                keyExtractor={(it) => String(it.stream_id)}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                removeClippedSubviews
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={7}
                updateCellsBatchingPeriod={40}
                ListEmptyComponent={<Text style={styles.empty}>Nenhum canal por aqui.</Text>}
                renderItem={({ item }) => {
                  const active = selected && String(selected.stream_id) === String(item.stream_id);
                  const fav = favs.includes(String(item.stream_id));
                  return (
                    <TvTouchable
                      style={[styles.chanRow, active && styles.chanRowActive]}
                      onPress={() => {
                        if (itemIsAdult(item, liveCats) && !adultUnlocked) {
                          requestAdultUnlock('Conteúdo adulto. Digite a senha para abrir este canal.', () => {
                            if (active) playLive(item);
                            else selectChannel(item);
                          });
                          return;
                        }
                        if (active) playLive(item);
                        else selectChannel(item);
                      }}
                    >
                      <Thumb uri={item.stream_icon} label={item.name} styles={styles} />
                      <View style={styles.rowText}>
                        <Text style={[styles.rowName, active && styles.rowNameActive]} numberOfLines={1}>
                          {item.name}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {item.category_name || (liveCats.find((c) => String(c.category_id) === String(item.category_id)) || {}).category_name || ''}
                        </Text>
                      </View>
                      <TvTouchable
                        onPress={() => toggleFav(item)}
                        style={styles.starBtn}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={[styles.star, fav && styles.starOn]}>{fav ? '★' : '☆'}</Text>
                      </TvTouchable>
                    </TvTouchable>
                  );
                }}
              />
            </View>
            <View style={styles.previewCol}>
              {selected ? (
                <>
                  <View style={styles.previewArt}>
                    {selected.stream_icon ? (
                      <Image source={{ uri: selected.stream_icon }} style={styles.previewLogo} resizeMode="contain" />
                    ) : (
                      <Text style={styles.previewLogoFallback}>
                        {(selected.name || '▶').slice(0, 1).toUpperCase()}
                      </Text>
                    )}
                  </View>
                  <Text style={styles.previewName} numberOfLines={2}>
                    {selected.name}
                  </Text>
                  <Text style={styles.previewCat} numberOfLines={1}>
                    {selCat ? selCat.category_name : selected.category_name || 'Ao vivo'}
                  </Text>
                  <View style={styles.epgBox}>
                    {epg.loading ? (
                      <ActivityIndicator size="small" color={GOLD} />
                    ) : epg.current ? (
                      <>
                        <Text style={styles.epgLabel}>AGORA • {fmtClock(epg.current._start)} — {fmtClock(epg.current._stop)}</Text>
                        <Text style={styles.epgTitle} numberOfLines={2}>
                          {epg.current.title}
                        </Text>
                        {epg.current.description ? (
                          <Text style={styles.epgDesc} numberOfLines={3}>
                            {epg.current.description}
                          </Text>
                        ) : null}
                        {epg.next ? (
                          <>
                            <Text style={[styles.epgLabel, { marginTop: 10 }]}>
                              A SEGUIR • {fmtClock(epg.next._start)} — {fmtClock(epg.next._stop)}
                            </Text>
                            <Text style={styles.epgNext} numberOfLines={2}>
                              {epg.next.title}
                            </Text>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <Text style={styles.epgEmpty}>Guia de programação não disponível para este canal.</Text>
                    )}
                  </View>
                  <TvTouchable
                    style={styles.watchBtn}
                    onPress={() => {
                      if (itemIsAdult(selected, liveCats) && !adultUnlocked) {
                        requestAdultUnlock('Conteúdo adulto. Digite a senha para assistir.', () => playLive(selected));
                        return;
                      }
                      playLive(selected);
                    }}
                  >
                    <Text style={styles.watchBtnText}>▶ ASSISTIR AGORA</Text>
                  </TvTouchable>
                  <TvTouchable style={styles.favBtn} onPress={() => toggleFav(selected)}>
                    <Text style={styles.favBtnText}>{isFav ? '★ Remover dos favoritos' : '☆ Adicionar aos favoritos'}</Text>
                  </TvTouchable>
                </>
              ) : (
                <Text style={styles.empty}>Escolha um canal na lista.</Text>
              )}
            </View>
          </View>
        )}
      </SafeAreaView>
    );
  }


  // ---- FILMES / SÉRIES: categorias | grade de pôsteres ----
  if (screen === 'vod' || screen === 'series') {
    const isVod = screen === 'vod';
    const cats = isVod ? visibleVodCats : visibleSeriesCats;
    const catId = isVod ? vodCatId : seriesCatId;
    const setCat = isVod ? setVodCatId : setSeriesCatId;
    const search = isVod ? vodSearch : seriesSearch;
    const setSearch = isVod ? setVodSearch : setSeriesSearch;
    const list = isVod ? vodFiltered : seriesFiltered;
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        {pinModals}
        <HeaderBar styles={styles} appName={APP_NAME} validity={validity} userLine={userLine} muted={MUTED} onLogout={logout}
          title={isVod ? 'Filmes' : 'Séries'}
          onBack={() => setScreen('home')}
          search={search}
          setSearch={setSearch}
          searchPlaceholder={isVod ? 'Buscar filme...' : 'Buscar série...'}
        />
        {error ? <Text style={[styles.error, { marginHorizontal: 16 }]}>{error}</Text> : null}
        {loadingList ? (
          <ActivityIndicator size="large" color={GOLD} style={{ marginTop: 40 }} />
        ) : (
          <View style={styles.twoCol}>
            <CatColumn styles={styles} visibleLiveTotal={visibleLiveTotal} favsCount={favs.length} liveCatCounts={liveCatCounts} onOpenCategory={openCategory} cats={cats} catId={catId} setCatId={setCat} />
            <View style={styles.gridCol}>
              <Text style={styles.colTitle}>
                {isVod ? 'FILMES' : 'SÉRIES'}
                {list.length ? ` (${list.length})` : ''}
              </Text>
              <FlatList
                data={list}
                numColumns={4}
                keyExtractor={(it) => String(it.stream_id || it.series_id)}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                removeClippedSubviews
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={7}
                updateCellsBatchingPeriod={40}
                columnWrapperStyle={styles.gridRow}
                ListEmptyComponent={<Text style={styles.empty}>Nada por aqui ainda.</Text>}
                renderItem={({ item }) => (
                  <TvTouchable
                    style={styles.posterCard}
                    onPress={() => {
                      const itemCats = isVod ? vodCats : seriesCats;
                      if (itemIsAdult(item, itemCats) && !adultUnlocked) {
                        requestAdultUnlock('Conteúdo adulto. Digite a senha para abrir.', () => {
                          if (isVod) playVod(item);
                          else openSeries(item);
                        });
                        return;
                      }
                      if (isVod) playVod(item);
                      else openSeries(item);
                    }}
                  >
                    <Poster uri={item.stream_icon || item.cover} label={item.name} styles={styles} />
                    <Text style={styles.posterTitle} numberOfLines={2}>
                      {item.name}
                    </Text>
                    <Text style={styles.posterMeta} numberOfLines={1}>
                      {[item.year, item.rating ? `★ ${item.rating}` : null].filter(Boolean).join('  •  ')}
                    </Text>
                  </TvTouchable>
                )}
              />
            </View>
          </View>
        )}
      </SafeAreaView>
    );
  }

  // ---- FAVORITOS ----
  if (screen === 'fav') {
    const hasAnyFav = favChannels.length > 0;
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        {pinModals}
        <HeaderBar styles={styles} appName={APP_NAME} validity={validity} userLine={userLine} muted={MUTED} onLogout={logout} title="Favoritos" onBack={() => setScreen('home')} />
        {loadingList ? (
          <ActivityIndicator size="large" color={GOLD} style={{ marginTop: 40 }} />
        ) : !hasAnyFav ? (
          <View style={styles.center}>
            <Text style={styles.empty}>Você ainda não tem canais favoritos.</Text>
            <Text style={[styles.empty, { marginTop: 8 }]}>
              Abra a TV ao Vivo e toque na estrela ★ de um canal.
            </Text>
          </View>
        ) : (
          <ScrollView style={styles.list}>
            {favChannels.length > 0 ? (
              <>
                <Text style={[styles.colTitle, { marginHorizontal: 16 }]}>CANAIS</Text>
                {favChannels.map((item) => (
                  <TvTouchable
                    key={String(item.stream_id)}
                    style={styles.row}
                    onPress={() => {
                      if (itemIsAdult(item, liveCats) && !adultUnlocked) {
                        requestAdultUnlock('Conteúdo adulto. Digite a senha para assistir.', () => playLive(item));
                        return;
                      }
                      playLive(item);
                    }}
                  >
                    <Thumb uri={item.stream_icon} label={item.name} styles={styles} />
                    <View style={styles.rowText}>
                      <Text style={styles.rowName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {item.category_name || ''}
                      </Text>
                    </View>
                    <TvTouchable onPress={() => toggleFav(item)} style={styles.starBtn}>
                      <Text style={[styles.star, styles.starOn]}>★</Text>
                    </TvTouchable>
                    <Text style={styles.rowArrow}>›</Text>
                  </TvTouchable>
                ))}
              </>
            ) : null}
          </ScrollView>
        )}
      </SafeAreaView>
    );
  }

  // ---- REPLAY ----
  if (screen === 'replay') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar hidden />
        <HeaderBar styles={styles} appName={APP_NAME} validity={validity} userLine={userLine} muted={MUTED} onLogout={logout} title="Replay" onBack={() => setScreen('home')} />
        <View style={[styles.center, { paddingHorizontal: 32 }]}>
          <Text style={styles.replayIcon}>↻</Text>
          <Text style={styles.replayTitle}>Replay em breve</Text>
          <Text style={styles.replayText}>
            A gravação dos programas (catch-up) ainda não está disponível nesta versão do app. Por enquanto,
            assista aos canais ao vivo na TV ao Vivo.
          </Text>
          <TvTouchable style={styles.btn} onPress={() => enterSection('live')}>
            <Text style={styles.btnText}>IR PARA TV AO VIVO</Text>
          </TvTouchable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar hidden />
      <Text style={styles.empty}>Tela não encontrada.</Text>
    </SafeAreaView>
  );
}

// SafeAreaProvider na raiz: o SafeAreaView do react-native-safe-area-context
// só recebe as margens do sistema (barra de navegação do Android em
// paisagem, notch, etc.) se houver um Provider acima dele. Sem o Provider
// as margens são zero e o conteúdo fica embaixo da faixa preta da barra
// de navegação — foi o que cortou o botão Sair na tela inicial.
export default function App() {
  return (
    <SafeAreaProvider>
      <AppInner />
      <UpdateChecker />
    </SafeAreaProvider>
  );
}

// Estilos gerados a partir das cores do tema em uso (trocam na hora
// quando o usuário escolhe outro tema — nada de cor fixa aqui dentro).
// Em TV (IS_TV) os alvos e textos ficam maiores e o container ganha
// margem contra overscan — numa TV 1920x1080 as bordas cortam alguns
// pixels, então nada pode encostar na borda da tela. No celular os
// valores são os mesmos de antes.
function makeStyles(c) {
  const NAVY = c.navy;
  const NAVY_DARK = c.navyDark;
  const CARD = c.card;
  const CARD_LIGHT = c.cardLight;
  const GOLD = c.gold;
  const ON_ACCENT = c.onAccent;
  const TEXT = c.text;
  const MUTED = c.muted;
  const RED = c.danger;
  const BORDER = c.border;
  const PLAYER_BG = c.playerBg;
  // Vermelho do IBO Player (blocos da tela inicial): fixo, igual em
  // todos os temas — é a marca visual da home estilo IBO.
  const IBO_RED = '#E50914';
  // Escala de TV: multiplica os tamanhos principais (texto e altura de
  // alvos) para ficarem legíveis/clicáveis a distância.
  const T = IS_TV ? 1.25 : 1;
  return StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: NAVY_DARK,
    // Margem segura contra overscan (só em TV): ~3% da tela em cada
    // lado, para nenhum conteúdo ficar cortado na borda.
    paddingHorizontal: IS_TV ? 48 : 0,
    paddingTop: IS_TV ? 24 : 0,
    paddingBottom: IS_TV ? 24 : 0,
  },
  // Anel de foco do controle remoto (TvTouchable/TvInput): borda dourada
  // do tema + leve destaque. É aplicado por cima do estilo do item.
  tvFocused: { borderWidth: 2, borderColor: GOLD },
  tvInputFocused: { borderWidth: 2, borderColor: GOLD },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  bootText: { color: GOLD, fontWeight: 'bold', fontSize: 22, marginTop: 12, letterSpacing: 3 },
  // Login em duas colunas (marca/WhatsApp | campos): ocupa a tela
  // inteira do celular deitado sem rolar; na TV sobe pela escala T.
  loginWrap: { flexGrow: 1, justifyContent: 'center', alignItems: 'stretch', paddingHorizontal: 24, paddingVertical: 12 },
  loginCard: { flex: 1, width: '100%', flexDirection: 'row', alignItems: 'center' },
  loginBrand: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingRight: 20 },
  loginForm: { flex: 1.15, justifyContent: 'center' },
  logoImg: { width: 72 * T, height: 72 * T, alignSelf: 'center' },
  logoText: { color: TEXT, fontSize: 24 * T, fontWeight: 'bold', textAlign: 'center', marginTop: 8, letterSpacing: 3 },
  loginSub: { color: MUTED, textAlign: 'center', marginTop: 4, fontSize: 13 * T },
  label: { color: TEXT, fontWeight: 'bold', marginBottom: 4, marginTop: 9, fontSize: 14 * T },
  input: {
    backgroundColor: CARD, color: TEXT, borderRadius: 10, paddingHorizontal: 14,
    paddingVertical: 9 * T, fontSize: 15 * T, borderWidth: 1, borderColor: BORDER,
  },
  error: { color: RED, marginTop: 10, textAlign: 'center', fontSize: 13 * T },
  btn: {
    backgroundColor: GOLD, borderRadius: 10, paddingVertical: 14,
    alignItems: 'center', marginTop: 22, paddingHorizontal: 28,
  },
  btnDisabled: { opacity: 0.6 },
  btnText: { color: ON_ACCENT, fontWeight: 'bold', fontSize: 16 * T, letterSpacing: 1 },
  loginNote: { color: MUTED, textAlign: 'center', marginTop: 10, fontSize: 11 * T },
  modeRow: { flexDirection: 'row', gap: 10, marginBottom: 4 },
  modeBtn: {
    flex: 1, backgroundColor: CARD, borderRadius: 10, borderWidth: 1,
    borderColor: BORDER, paddingVertical: 10 * T, alignItems: 'center',
  },
  modeBtnActive: { backgroundColor: GOLD, borderColor: GOLD },
  modeBtnText: { color: TEXT, fontWeight: 'bold', fontSize: 14 * T },
  modeBtnTextActive: { color: ON_ACCENT },
  pasteBtn: {
    backgroundColor: CARD, borderRadius: 10, borderWidth: 1, borderColor: GOLD,
    paddingVertical: 10 * T, alignItems: 'center', marginTop: 12,
  },
  pasteBtnText: { color: GOLD, fontWeight: 'bold', fontSize: 14 * T },
  whatsappBtn: {
    backgroundColor: '#128C4B', borderRadius: 10, paddingVertical: 10 * T,
    alignItems: 'center', marginTop: 14, paddingHorizontal: 16, alignSelf: 'stretch',
  },
  whatsappBtnText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 14 * T, textAlign: 'center' },
  whatsappNumber: { color: '#FFFFFF', fontSize: 14 * T, marginTop: 2, textAlign: 'center' },
  whatsappOnlyText: {
    color: MUTED, textAlign: 'center', marginTop: 14, fontSize: 14 * T, fontWeight: 'bold',
  },
  // Configurações (tela cheia sobre a home, rolável, foco D-pad).
  settingsOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: NAVY_DARK, zIndex: 50, elevation: 50,
  },
  settingsHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingTop: 12, paddingBottom: 6,
  },
  settingsHeadTitle: { color: TEXT, fontSize: 20 * T, fontWeight: 'bold' },
  settingsClose: {
    backgroundColor: CARD, borderRadius: 10, borderWidth: 1, borderColor: BORDER,
    paddingHorizontal: 16, paddingVertical: 9 * T,
  },
  settingsCloseText: { color: GOLD, fontWeight: 'bold', fontSize: 14 * T },
  settingsScroll: { paddingHorizontal: 18, paddingBottom: 24 },
  settingsBox: {
    backgroundColor: CARD, borderRadius: 12, borderWidth: 1, borderColor: BORDER,
    marginTop: 10, padding: 14,
  },
  settingsTitle: { color: TEXT, fontSize: 16 * T, fontWeight: 'bold', marginBottom: 8 },
  settingsHint: { color: MUTED, fontSize: 13 * T, marginTop: 8 },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap' },
  optionBtn: {
    backgroundColor: NAVY, borderRadius: 10, borderWidth: 1, borderColor: BORDER,
    paddingHorizontal: 14, paddingVertical: 10 * T, marginRight: 8, marginBottom: 8,
  },
  optionBtnActive: { backgroundColor: GOLD, borderColor: GOLD },
  optionBtnText: { color: TEXT, fontWeight: 'bold', fontSize: 14 * T },
  optionBtnTextActive: { color: ON_ACCENT },
  settingsBtn: {
    backgroundColor: GOLD, borderRadius: 10, paddingVertical: 12 * T,
    alignItems: 'center', paddingHorizontal: 20, alignSelf: 'flex-start',
  },
  settingsBtnText: { color: ON_ACCENT, fontWeight: 'bold', fontSize: 15 * T },
  settingsVersion: { color: MUTED, textAlign: 'center', marginTop: 16, fontSize: 12 * T },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8,
  },
  backBtn: { paddingHorizontal: 6, paddingVertical: 8, minWidth: 64 },
  backBtnText: { color: GOLD, fontSize: 15 * T, fontWeight: 'bold' },
  headerCenter: { flex: 1, marginLeft: 4 },
  headerTitle: { color: TEXT, fontSize: 20 * T, fontWeight: 'bold', letterSpacing: 1 },
  headerSub: { color: MUTED, fontSize: 11, marginTop: 1 },
  searchTop: {
    flex: 1.4, backgroundColor: CARD, color: TEXT, borderRadius: 10,
    marginHorizontal: 10, paddingHorizontal: 12, paddingVertical: 8 * T, fontSize: 14 * T,
  },
  logoutBtn: { backgroundColor: CARD, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  logoutText: { color: TEXT, fontWeight: 'bold' },
  homeHeader: {
    position: 'relative', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 20, paddingTop: 10, paddingBottom: 2,
  },
  homeLogo: { width: 200, height: 54 },
  homeBrandText: { color: TEXT, fontSize: 24 * T, fontWeight: 'bold', letterSpacing: 3, textAlign: 'center' },
  homeBrand: { flexDirection: 'row', alignItems: 'center' },
  homeAppName: { color: TEXT, fontSize: 22 * T, fontWeight: 'bold', letterSpacing: 2, marginLeft: 10 },
  homeValidity: { position: 'absolute', right: 20, top: 10, alignItems: 'flex-end' },
  versionText: { color: MUTED, fontSize: 11, marginTop: 2 },
  // Tela inicial estilo IBO: logo centralizada no topo, validade no
  // canto superior direito, Live grande à esquerda + grade 2x2 em
  // blocos vermelhos, banner à direita com os botões pequenos embaixo.
  homeBody: { flex: 1, flexDirection: 'row', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 },
  homeLeft: { flex: 1, flexDirection: 'row', marginRight: 12 },
  liveTile: {
    width: '34%', backgroundColor: IBO_RED, borderRadius: 8,
    justifyContent: 'center', alignItems: 'center', marginRight: 10,
  },
  liveTileIcon: { color: '#FFFFFF', fontSize: 52 },
  liveTileLabel: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 20 * T, marginTop: 10, letterSpacing: 1 },
  homeGrid: { flex: 1, flexDirection: 'row', flexWrap: 'wrap' },
  miniTile: {
    width: '48%', height: '48%', backgroundColor: IBO_RED, borderRadius: 8,
    margin: '1%', justifyContent: 'center', alignItems: 'center',
  },
  miniTileIcon: { color: '#FFFFFF', fontSize: 28 },
  miniTileLabel: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 14 * T, marginTop: 6, letterSpacing: 0.5 },
  tileSub: { color: 'rgba(255,255,255,0.85)', fontSize: 11 * T, marginTop: 3 },
  homeRight: { width: '42%' },
  bannerWrap: {
    flex: 1, borderRadius: 14, overflow: 'hidden',
    backgroundColor: CARD, borderWidth: 1, borderColor: BORDER,
  },
  bannerTouch: { flex: 1 },
  bannerImg: { width: '100%', height: '100%' },
  bannerTitleBox: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.65)', paddingHorizontal: 12, paddingVertical: 8,
  },
  bannerTitle: { color: TEXT, fontSize: 16, fontWeight: 'bold' },
  // Carrossel Top 10: selo, bolinhas de posição e setas ‹ › (foco do
  // controle remoto e toque) sobre o banner.
  top10Badge: {
    position: 'absolute', top: 8, left: 8, backgroundColor: IBO_RED,
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4,
  },
  top10BadgeText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 11, letterSpacing: 0.5 },
  top10Sub: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 2 },
  top10Dots: { position: 'absolute', top: 10, right: 10, flexDirection: 'row' },
  top10Dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.45)', marginLeft: 5 },
  top10DotActive: { backgroundColor: '#FFFFFF' },
  bannerArrow: {
    position: 'absolute', top: '38%', width: 44, height: 64,
    justifyContent: 'center', alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 8,
  },
  bannerArrowLeft: { left: 6 },
  bannerArrowRight: { right: 6 },
  bannerArrowText: { color: '#FFFFFF', fontSize: 30, fontWeight: 'bold' },
  // Modal de detalhes do Top 10 (poster, título, nota, sinopse).
  top10Card: { maxWidth: 560, width: '92%' },
  top10Poster: { width: 120, height: 180, borderRadius: 8, alignSelf: 'center' },
  top10DetailTitle: { color: TEXT, fontSize: 18, fontWeight: 'bold', textAlign: 'center', marginTop: 12 },
  top10DetailMeta: { color: MUTED, fontSize: 13, textAlign: 'center', marginTop: 4 },
  top10OverviewWrap: { maxHeight: 150, marginTop: 10 },
  top10Overview: { color: TEXT, fontSize: 14, lineHeight: 20 },
  loadingText: { color: MUTED, textAlign: 'center', marginTop: 12, fontSize: 14 },
  homeActions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  homeActionBtn: {
    flex: 1, backgroundColor: CARD, borderRadius: 10, borderWidth: 1, borderColor: IBO_RED,
    paddingVertical: 8, alignItems: 'center', marginHorizontal: 3,
  },
  homeActionIcon: { color: '#FFFFFF', fontSize: 18 },
  homeActionText: { color: '#FFFFFF', fontSize: 11 * T, fontWeight: 'bold', marginTop: 2 },
  noticeBox: {
    backgroundColor: CARD, borderRadius: 12, borderWidth: 1, borderColor: GOLD,
    marginHorizontal: 16, marginTop: 8, padding: 12,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  noticeText: { color: TEXT, fontSize: 13, flex: 1, marginRight: 10, lineHeight: 18 },
  noticeBtn: { backgroundColor: GOLD, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
  noticeBtnText: { color: ON_ACCENT, fontWeight: 'bold', fontSize: 13 },
  threeCol: { flex: 1, flexDirection: 'row', paddingHorizontal: 12, paddingBottom: 8 },
  twoCol: { flex: 1, flexDirection: 'row', paddingHorizontal: 12, paddingBottom: 8 },
  catCol: { width: 190, marginRight: 10, backgroundColor: NAVY, borderRadius: 12, padding: 8 },
  midCol: { flex: 1, marginRight: 10 },
  gridCol: { flex: 1 },
  previewCol: {
    width: 250, backgroundColor: CARD, borderRadius: 12, padding: 12,
  },
  colTitle: { color: MUTED, fontWeight: 'bold', fontSize: 12, letterSpacing: 1, marginBottom: 8, marginTop: 2 },
  catItem: { paddingVertical: 9 * T, paddingHorizontal: 10, borderRadius: 8, marginBottom: 2 },
  catItemActive: { backgroundColor: GOLD },
  catItemText: { color: TEXT, fontSize: 13 * T, fontWeight: 'bold' },
  catItemTextActive: { color: ON_ACCENT },
  chanRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: CARD,
    marginBottom: 6, borderRadius: 10, padding: 8 * T,
  },
  chanRowActive: { backgroundColor: CARD_LIGHT, borderWidth: 1, borderColor: GOLD },
  thumb: { width: 48, height: 48, borderRadius: 8, backgroundColor: NAVY },
  thumbFallback: { justifyContent: 'center', alignItems: 'center' },
  thumbFallbackText: { color: GOLD, fontSize: 20, fontWeight: 'bold' },
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: CARD,
    marginHorizontal: 16, marginBottom: 8, borderRadius: 10, padding: 10,
  },
  rowText: { flex: 1, marginLeft: 12 },
  rowName: { color: TEXT, fontSize: 14 * T, fontWeight: 'bold' },
  rowNameActive: { color: GOLD },
  rowSub: { color: MUTED, fontSize: 11, marginTop: 2 },
  rowArrow: { color: GOLD, fontSize: 22, fontWeight: 'bold', marginLeft: 8 },
  starBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  star: { color: MUTED, fontSize: 20 },
  starOn: { color: GOLD },
  previewArt: {
    height: 110, backgroundColor: NAVY, borderRadius: 10,
    justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
  },
  previewLogo: { width: '86%', height: '86%' },
  previewLogoFallback: { color: GOLD, fontSize: 44, fontWeight: 'bold' },
  previewName: { color: TEXT, fontSize: 16, fontWeight: 'bold', marginTop: 10 },
  previewCat: { color: MUTED, fontSize: 12, marginTop: 2 },
  epgBox: { backgroundColor: NAVY, borderRadius: 10, padding: 10, marginTop: 10, minHeight: 74 },
  epgLabel: { color: GOLD, fontSize: 11, fontWeight: 'bold', letterSpacing: 0.5 },
  epgTitle: { color: TEXT, fontSize: 14, fontWeight: 'bold', marginTop: 3 },
  epgDesc: { color: MUTED, fontSize: 12, marginTop: 3, lineHeight: 16 },
  epgNext: { color: TEXT, fontSize: 13, marginTop: 3 },
  epgEmpty: { color: MUTED, fontSize: 12, lineHeight: 17 },
  watchBtn: {
    backgroundColor: GOLD, borderRadius: 10, paddingVertical: 12,
    alignItems: 'center', marginTop: 12,
  },
  watchBtnText: { color: ON_ACCENT, fontWeight: 'bold', fontSize: 15 * T, letterSpacing: 0.5 },
  favBtn: {
    backgroundColor: 'transparent', borderWidth: 1, borderColor: GOLD,
    borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 8,
  },
  favBtnText: { color: GOLD, fontWeight: 'bold', fontSize: 13 },
  poster: { width: '100%', aspectRatio: 2 / 3, borderRadius: 10, backgroundColor: NAVY },
  posterFallback: { justifyContent: 'center', alignItems: 'center' },
  posterFallbackText: { color: GOLD, fontSize: 30, fontWeight: 'bold' },
  gridRow: { justifyContent: 'space-between' },
  posterCard: { width: '23%', marginBottom: 14 },
  posterTitle: { color: TEXT, fontSize: 12 * T, fontWeight: 'bold', marginTop: 6 },
  posterMeta: { color: MUTED, fontSize: 11, marginTop: 2 },
  list: { flex: 1, marginTop: 8 },
  empty: { color: MUTED, textAlign: 'center', marginTop: 40 },
  plot: { color: MUTED, marginTop: 10, lineHeight: 18, fontSize: 13 },
  seasonTitle: { color: GOLD, fontWeight: 'bold', fontSize: 15, marginTop: 14, marginBottom: 6 },
  episodesBody: { flex: 1, flexDirection: 'row', paddingHorizontal: 14, paddingBottom: 10 },
  episodesLeft: { width: 220, marginRight: 14 },
  epPoster: { aspectRatio: 2 / 3 },
  epTitle: { color: TEXT, fontSize: 17, fontWeight: 'bold', marginTop: 10 },
  epMeta: { color: MUTED, fontSize: 12, marginTop: 3 },
  episodesRight: { flex: 1 },
  epRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: CARD,
    marginBottom: 6, borderRadius: 10, padding: 9,
  },
  epPlay: {
    width: 36, height: 36, borderRadius: 18, backgroundColor: GOLD,
    justifyContent: 'center', alignItems: 'center',
  },
  epPlayText: { color: ON_ACCENT, fontSize: 15, marginLeft: 2 },
  replayIcon: { color: GOLD, fontSize: 56 },
  replayTitle: { color: TEXT, fontSize: 22, fontWeight: 'bold', marginTop: 10 },
  replayText: { color: MUTED, textAlign: 'center', marginTop: 10, lineHeight: 20, maxWidth: 480 },
  playerWrap: { flex: 1, backgroundColor: PLAYER_BG },
  // Container do player: sem a margem de overscan — o vídeo é tela
  // cheia de verdade; a margem só vale para as telas de navegação.
  playerContainer: { flex: 1, backgroundColor: PLAYER_BG },
  video: { flex: 1 },
  // Área do vídeo (relative) para o overlay focável da TV ficar por
  // cima do VideoView sem cobrir a barra de baixo.
  videoArea: { flex: 1, position: 'relative' },
  // TV: cobre a área do vídeo; Enter aqui pausa/retoma. Transparente
  // (o vídeo aparece através) e sem anel de foco (noRing).
  playerTouch: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center', alignItems: 'center',
  },
  pausedBadge: {
    backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: 12,
    paddingHorizontal: 24, paddingVertical: 14, alignItems: 'center',
  },
  pausedBadgeText: { color: TEXT, fontWeight: 'bold', fontSize: 22 * T, letterSpacing: 1 },
  pausedBadgeSub: { color: MUTED, fontSize: 13 * T, marginTop: 6 },
  playerBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: PLAYER_BG, paddingHorizontal: 12, paddingVertical: 10,
  },
  playerBtn: { backgroundColor: CARD, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  playerBtnText: { color: TEXT, fontWeight: 'bold' },
  playerTitle: { color: TEXT, flex: 1, textAlign: 'center', marginHorizontal: 10, fontWeight: 'bold' },
  // Seletor de temas (login + tela inicial).
  themeRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingHorizontal: 8, marginTop: 4 },
  themeCard: {
    width: 104, backgroundColor: CARD, borderRadius: 12, padding: 8,
    marginHorizontal: 4, marginBottom: 8, borderWidth: 1, borderColor: BORDER, alignItems: 'center',
  },
  themeCardActive: { borderColor: GOLD, borderWidth: 2, backgroundColor: CARD_LIGHT },
  themeSwatches: { flexDirection: 'row', marginBottom: 6 },
  themeDot: { width: 22, height: 22, borderRadius: 11, marginHorizontal: 3, borderWidth: 1, borderColor: BORDER },
  themeName: { color: TEXT, fontWeight: 'bold', fontSize: 14 },
  themeNameActive: { color: GOLD },
  themeCheck: { color: GOLD, fontSize: 11, fontWeight: 'bold', marginTop: 2 },
  themeBtn: { backgroundColor: CARD, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, marginRight: 8 },
  themeBtnText: { color: GOLD, fontWeight: 'bold' },
  headerBtns: { flexDirection: 'row', alignItems: 'center' },
  themeLink: { alignItems: 'center', marginTop: 10, paddingVertical: 6 },
  themeLinkText: { color: GOLD, fontWeight: 'bold', fontSize: 14 },
  // Bloqueio por senha do conteúdo adulto (modal + ajustes).
  pinOverlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center', alignItems: 'center', padding: 24,
  },
  pinCard: {
    width: '100%', maxWidth: 420, backgroundColor: CARD, borderRadius: 14,
    padding: 20, borderWidth: 1, borderColor: BORDER,
  },
  pinTitle: { color: TEXT, fontSize: 18, fontWeight: 'bold', textAlign: 'center' },
  pinText: { color: MUTED, fontSize: 13, textAlign: 'center', marginTop: 8, lineHeight: 18 },
  pinError: { color: RED, marginTop: 10, textAlign: 'center' },
  pinBtns: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 18 },
  pinBtn: {
    paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8,
    marginLeft: 8, backgroundColor: CARD_LIGHT,
  },
  pinBtnCancel: { backgroundColor: CARD_LIGHT },
  pinBtnOk: { backgroundColor: GOLD },
  pinBtnText: { color: TEXT, fontWeight: 'bold' },
  pinBtnOkText: { color: ON_ACCENT },
  adultBox: {
    backgroundColor: CARD, borderRadius: 12, borderWidth: 1, borderColor: BORDER,
    marginHorizontal: 16, marginTop: 10, padding: 14,
  },
  adultTitle: { color: TEXT, fontWeight: 'bold', fontSize: 15 },
  adultRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  adultLabel: { color: TEXT, fontSize: 14 },
  adultToggle: {
    backgroundColor: CARD_LIGHT, paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 8, borderWidth: 1, borderColor: BORDER,
  },
  adultToggleOn: { backgroundColor: GOLD, borderColor: GOLD },
  adultToggleText: { color: TEXT, fontWeight: 'bold' },
  adultToggleTextOn: { color: ON_ACCENT },
  adultHint: { color: MUTED, fontSize: 12, lineHeight: 17, marginTop: 10 },
  adultBtn: {
    marginTop: 12, backgroundColor: CARD_LIGHT, borderRadius: 8,
    paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: BORDER,
  },
  adultBtnText: { color: TEXT, fontWeight: 'bold', fontSize: 13 },
  });
}
