🇺🇸 [English](README.md) | 🇧🇷 Português

# mcp-youtube

Um servidor MCP que permite a assistentes de IA ler seus canais do YouTube pelas APIs oficiais do Google: dados do canal e dos vídeos, analytics de dono (tempo assistido, curva de retenção, origens de tráfego) e impressões e taxa de cliques das miniaturas. Um só servidor atende quantos canais você quiser, cada um autorizado uma vez com um nome de perfil.

> **Projeto não oficial:** não tem vínculo com o Google nem com o YouTube. O Google não publica um servidor MCP oficial do YouTube.

## O que ele cobre

| API do Google | Usada para |
| --- | --- |
| YouTube Data API v3 | Canal, uploads, títulos, descrições, tags, durações, contadores públicos |
| YouTube Analytics API v2 | Analytics de dono: visualizações, tempo assistido, duração e porcentagem média vista, curva de retenção, origens de tráfego, inscritos, Shorts x vídeos longos |
| YouTube Reporting API | Arquivos diários de alcance: impressões e taxa de cliques das miniaturas |

Por padrão um perfil é **somente leitura**: recebe só permissões de leitura e não consegue mudar nada visível num canal. Um perfil autorizado com `access: "edit"` recebe também uma permissão de edição, usada só pelas ferramentas de edição: dados de um vídeo (título, descrição, tags, categoria, idiomas, visibilidade e agendamento), arquivos de legenda e playlists. Enviar ou apagar vídeos não faz parte deste servidor.

## Requisitos

- Node.js 20 ou mais recente
- Um projeto no Google Cloud com as três APIs acima ativadas e um cliente OAuth do tipo **App para computador** (veja [Configuração no Google Cloud](#configuração-no-google-cloud))

## Instalação

> **Status:** testado só contra uma API do Google simulada. Ainda não está no npm, então os comandos `npx` abaixo só vão funcionar depois da publicação. Para experimentar agora, clone este repositório, execute `npm install` e `npm run build`, e configure seu cliente com `"command": "node"` e `"args": ["<caminho do repositório>/packages/mcp-youtube/dist/index.js"]`.

**Claude Code**

```bash
claude mcp add youtube --transport stdio --env YOUTUBE_CLIENT_ID=seu-id --env YOUTUBE_CLIENT_SECRET=seu-secret -- npx -y @rafaelltlins/mcp-youtube
```

**Claude Desktop, Cursor e outros clientes com configuração em JSON**

```json
{
  "mcpServers": {
    "youtube": {
      "command": "npx",
      "args": ["-y", "@rafaelltlins/mcp-youtube"],
      "env": {
        "YOUTUBE_CLIENT_ID": "seu-id.apps.googleusercontent.com",
        "YOUTUBE_CLIENT_SECRET": "seu-secret"
      }
    }
  }
}
```

No Windows, se o cliente não conseguir iniciar o `npx`, use `"command": "cmd"` e adicione `"/c", "npx"` ao início de `args`.

## Configuração

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `YOUTUBE_CLIENT_ID` | Sim | Client ID do seu cliente OAuth de computador |
| `YOUTUBE_CLIENT_SECRET` | Sim | Client secret do mesmo cliente |
| `YOUTUBE_MCP_HOME` | Não | Pasta dos perfis e dos relatórios em cache. O padrão é `%APPDATA%\mcp-youtube` no Windows e `~/.config/mcp-youtube` nos outros sistemas |

## Perfis: um por canal

Um perfil é um nome que você escolhe, como `meu-canal`, ligado a uma conta Google e a um canal. O `auth_start` abre o login do Google no navegador; você escolhe a conta e, quando ela tem vários, o canal ou a conta de marca. A autorização fica salva em `<YOUTUBE_MCP_HOME>/profiles/<perfil>.json`, fora de qualquer pasta de projeto, e nenhuma ferramenta devolve o token.

Quem deve fazer o login: a conta dona do canal, ou um proprietário ou gerente da conta de marca dele. O acesso dado só pelas permissões do canal no YouTube Studio pode não chegar à API de Analytics.

## Ferramentas

| Ferramenta | O que faz | Altera algo? |
| --- | --- | --- |
| `auth_start` | Autoriza um canal com um nome de perfil (login no navegador) | Salva o perfil localmente |
| `auth_status` | Lista os perfis autorizados e logins pendentes | Não |
| `auth_remove` | Esquece um perfil neste computador | Apaga o perfil local |
| `channel_overview` | Id, @handle, inscritos, visualizações e número de vídeos do canal | Não |
| `list_videos` | Uploads com data, visibilidade, duração e contadores | Não |
| `video_details` | Título, descrição, tags e contadores de até 50 vídeos | Não |
| `comments` | Comentários públicos de um vídeo ou do canal inteiro, com as respostas, e quais o dono ainda não respondeu (comentários retidos para revisão não entram) | Não |
| `video_report` | Analytics de um vídeo, origens de tráfego, curva de retenção (com 30 s e 60 s) e série diária | Não |
| `analytics_query` | Qualquer relatório da API de Analytics que as outras não cubram | Não |
| `reach_setup` | Liga os arquivos diários de impressões e CTR (uma vez por canal, o quanto antes) | Cria tarefas de relatório, nada visível |
| `reach_metrics` | Impressões e CTR por vídeo a partir desses arquivos | Guarda os arquivos em cache |
| `snapshot` | Salva um JSON com tudo isso para o canal inteiro | Grava um arquivo |
| `playlists` | As playlists do canal, ou os vídeos de uma, em ordem | Não |
| `video_update` | Título, descrição, tags, categoria, idiomas, visibilidade, agendamento (`publish_at`) ou declarações (conteúdo alterado por IA, para crianças, promoção paga) de um vídeo (o que não for passado fica como está) | **Sim** (edição) |
| `video_localizations` | Título e descrição de um vídeo em outros idiomas (do texto ou de arquivos); os demais idiomas ficam como estão | **Sim** (edição) |
| `captions_list` | As faixas de legenda de um vídeo | Não (pede acesso de edição) |
| `caption_download` | Salva uma faixa de legenda (inclusive a automática do YouTube) num arquivo | Não (pede acesso de edição) |
| `caption_upload` | Envia um .srt/.vtt como faixa de legenda; só substitui a faixa do dono quando pedido | **Sim** (edição) |
| `playlist_save` | Cria uma playlist, ou muda título, descrição e visibilidade de uma | **Sim** (edição) |
| `playlist_add` | Acrescenta vídeos a uma playlist, em ordem, pulando os que já estão nela | **Sim** (edição) |

Toda ferramenta de edição aceita `dry_run: true`, que mostra o que mudaria sem enviar nada.

Todas são gratuitas; só usam a cota diária da API do seu projeto (10.000 unidades na Data API). Enviar uma legenda custa 400 unidades; as outras mudanças, 50.

## Chamar uma ferramenta de um script

`mcp-youtube-call` roda uma ferramenta sem cliente MCP, para scripts e programas de automação no mesmo computador:

```bash
mcp-youtube-call --list
mcp-youtube-call video_details '{"profile": "meu-canal", "video_ids": ["abc123"]}'
mcp-youtube-call video_update @args.json
```

Imprime o JSON da ferramenta e sai com 1 quando ela acusa erro. Usa os perfis já autorizados (a autorização é feita uma
vez por um cliente MCP: `auth_start` espera o navegador). As credenciais vêm do ambiente ou, se faltarem lá, de
`credentials.env` na pasta dos perfis (`%APPDATA%\mcp-youtube` no Windows, `~/.config/mcp-youtube` nos outros), um
`CHAVE=valor` por linha: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` e, se quiser, `YOUTUBE_API_KEY`. Guarde esse
arquivo só para você: quem o lê, junto com os perfis, age no canal.

## Bom saber

- **Atraso dos dados:** o Analytics costuma chegar com 2 a 3 dias de atraso. Um vídeo publicado ontem ainda não tem analytics.
- **Impressões e CTR começam quando você pede:** o YouTube só gera os arquivos de alcance a partir do dia em que o `reach_setup` roda, cerca de 2 dias depois, e os dias anteriores podem não vir.
- **Histórico:** rode o `snapshot` uma vez por dia numa pasta do canal; os arquivos viram o histórico do canal para qualquer ferramenta de análise.
- **Séries diárias:** a série de cada vídeo começa no dia da publicação, e a do canal no dia do primeiro vídeo (ou nos últimos `daily_days` dias), para os arquivos não se encherem de dias vazios.
- **Shorts:** `likely_short` é um palpite pela duração. O `content_types` do snapshot usa a divisão do próprio Analytics.

## Configuração no Google Cloud

Em resumo: um projeto no Google Cloud com as três APIs ativadas, uma tela de consentimento publicada com os dois escopos de leitura e um cliente OAuth do tipo **App para computador**. O passo a passo, com as armadilhas e a solução dos erros comuns, está em **[GOOGLE_CLOUD.pt-BR.md](GOOGLE_CLOUD.pt-BR.md)**.

## Desenvolvimento

```bash
npm install
npm run build --workspace @rafaelltlins/mcp-youtube
npm test --workspace @rafaelltlins/mcp-youtube
```

Os testes rodam contra um servidor do Google simulado: login, renovação do token, todas as APIs e os arquivos de alcance.

## Privacidade

Veja a [política de privacidade](PRIVACY.pt-BR.md).

## Licença

[MIT](LICENSE)
