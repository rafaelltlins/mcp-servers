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

Esta versão é **somente leitura**: pede ao Google só permissões de leitura e não consegue mudar nada visível num canal.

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
| `video_report` | Analytics de um vídeo, origens de tráfego, curva de retenção (com 30 s e 60 s) e série diária | Não |
| `analytics_query` | Qualquer relatório da API de Analytics que as outras não cubram | Não |
| `reach_setup` | Liga os arquivos diários de impressões e CTR (uma vez por canal, o quanto antes) | Cria tarefas de relatório, nada visível |
| `reach_metrics` | Impressões e CTR por vídeo a partir desses arquivos | Guarda os arquivos em cache |
| `snapshot` | Salva um JSON com tudo isso para o canal inteiro | Grava um arquivo |

Todas são gratuitas; só usam a cota diária da API do seu projeto (10.000 unidades na Data API).

## Bom saber

- **Atraso dos dados:** o Analytics costuma chegar com 2 a 3 dias de atraso. Um vídeo publicado ontem ainda não tem analytics.
- **Impressões e CTR começam quando você pede:** o YouTube só gera os arquivos de alcance a partir do dia em que o `reach_setup` roda, cerca de 2 dias depois, e os dias anteriores podem não vir.
- **Histórico:** rode o `snapshot` uma vez por dia numa pasta do canal; os arquivos viram o histórico do canal para qualquer ferramenta de análise.
- **Séries diárias:** a série de cada vídeo começa no dia da publicação, e a do canal no dia do primeiro vídeo (ou nos últimos `daily_days` dias), para os arquivos não se encherem de dias vazios.
- **Shorts:** `likely_short` é um palpite pela duração. O `content_types` do snapshot usa a divisão do próprio Analytics.

## Configuração no Google Cloud

1. Crie um projeto em <https://console.cloud.google.com>.
2. Em **APIs e serviços > Biblioteca**, ative a **YouTube Data API v3**, a **YouTube Analytics API** e a **YouTube Reporting API**.
3. Em **Google Auth Platform** (tela de consentimento OAuth), escolha **Externo**, preencha o nome do app e seu email, e adicione os escopos `youtube.readonly` e `yt-analytics.readonly`.
4. Em **Público-alvo**, adicione suas contas Google como usuários de teste e clique em **Publicar app** para passar a **Em produção**. Em modo de teste, o login expira a cada 7 dias. Apps não verificados em produção mostram um aviso no login, o que não é problema para uso próprio.
5. Em **Clientes**, crie um cliente OAuth do tipo **App para computador** e copie o client ID e o secret para a configuração acima.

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
