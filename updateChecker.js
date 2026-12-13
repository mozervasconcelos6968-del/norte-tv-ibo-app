// Atualizacao automatica: ao abrir o app (e ao voltar para ele), consulta
// o arquivo publico de versoes e, se houver versao nova, mostra um aviso
// com botao para baixar o APK e instalar por cima, sem perder os dados.
// Falha de rede = silencio (nunca atrapalha o uso do app).
import React, { useEffect, useState } from 'react';
import { AppState, Linking, Modal, Text, TouchableOpacity, View } from 'react-native';

const APP_SLUG = 'ibo';
const APP_NAME = 'IBO';
const APP_VERSION_CODE = 4;
const UPDATE_URL = 'https://mozervasconcelos6968-del.github.io/norte-tv-painel-iptv/versoes-apps.json';

export default function UpdateChecker() {
  const [update, setUpdate] = useState(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      try {
        const res = await fetch(UPDATE_URL + '?t=' + Date.now());
        if (!res.ok) return;
        const json = await res.json();
        const info = json && json[APP_SLUG];
        if (!cancelled && info && Number(info.versionCode) > APP_VERSION_CODE && info.apkUrl) {
          setUpdate(info);
          setVisible(true);
        }
      } catch (e) {
        // Sem rede ou arquivo indisponivel: silencio.
      }
    }
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      cancelled = true;
      if (sub && sub.remove) sub.remove();
    };
  }, []);

  if (!update) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => setVisible(false)}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center', padding: 24 }}>
        <View style={{ width: '100%', maxWidth: 440, backgroundColor: '#0A1C56', borderRadius: 16, borderWidth: 1, borderColor: '#F5C542', padding: 24 }}>
          <Text style={{ color: '#F5C542', fontSize: 20, fontWeight: 'bold', textAlign: 'center' }}>
            Atualização disponível
          </Text>
          <Text style={{ color: '#FFFFFF', fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 14 }}>
            {`Saiu a versão ${update.version || ''} do ${APP_NAME}. Toque em Atualizar agora: o download começa sozinho e, quando terminar, é só tocar na notificação para instalar por cima, sem perder seus dados.`}
          </Text>
          <TouchableOpacity
            hasTVPreferredFocus
            onPress={() => {
              setVisible(false);
              Linking.openURL(update.apkUrl).catch(() => {});
            }}
            style={{ backgroundColor: '#F5C542', borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 22 }}
          >
            <Text style={{ color: '#0A1C56', fontSize: 16, fontWeight: 'bold' }}>Atualizar agora</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setVisible(false)}
            style={{ borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 10 }}
          >
            <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: 'bold' }}>Depois</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
