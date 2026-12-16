# IBO

App universal Xtream (usuario + senha + DNS no app), TV Box/Android TV/celular. Laranja #ea580c, fundo #1a0505, sem banner automatico. Package com.nortetv.ibo, v1.1.0.

## v1.0.1
Login em duas colunas ocupando a tela inteira (sem rolar), botão verde "Contate o revendedor para obter seu acesso" com WhatsApp vindo do painel (`panelClient.js`, código `ibo`; app vendido troca só o `APP_CODE`), Configurações completas salvas no aparelho (qualidade/buffer, formato da tela, legenda, PIN adulto 0000 trocável, limpar cache, teste de velocidade, temas laranja/vermelho/verde) e correção do teclado da busca fechando ao digitar. Universal usuário+senha+DNS e sem banner, como antes.

## v1.1.0 — Lista M3U direta (sem painel)
Tela de entrada com duas abas: "Usuário e senha" (Xtream, como antes) e
"Lista M3U": cola a URL da lista (botão Colar URL), nome opcional, o app
baixa e separa canais/filmes/séries pelas categorias (group-title) e pelo
tipo do link (/live/ /movie/ /series/, episódio S01E02 agrupado por série).
Lista salva no aparelho: entra sozinha na próxima abertura; Trocar Playlist
apaga a credencial salva. Player usa o link direto da lista (troca
.m3u8/.ts no botão do player). Parser em `m3u.js` (JS puro, testável fora
do app).
