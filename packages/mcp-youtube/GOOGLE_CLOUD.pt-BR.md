🇺🇸 [English](GOOGLE_CLOUD.md) | 🇧🇷 Português

# Configuração no Google Cloud

Feita **uma vez**, serve para todos os seus canais. Leva uns 15 minutos. No fim você terá um *client ID* e um *client secret* que o mcp-youtube usa para pedir ao Google acesso de leitura aos seus canais. Não tem custo: as APIs do YouTube são gratuitas dentro da cota diária, e nenhuma etapa pede cartão.

Cada pessoa cria o próprio projeto e o próprio cliente. Não compartilhe o seu secret.

Os nomes dos menus podem variar um pouco conforme o idioma e as atualizações do console.

## Antes de começar

- **Conta do projeto no Cloud:** qualquer conta Google sua. Ela só é a dona do projeto e não precisa ser a dona dos canais.
- **Conta do login de cada canal (mais tarde, no `auth_start`):** a conta dona do canal, ou um proprietário ou gerente da conta de marca dele.

## Parte 1 — Criar o projeto

1. Abra <https://console.cloud.google.com> e entre com a conta escolhida. Aceite os termos se for o primeiro acesso.
2. No seletor de projetos (topo, ao lado do logo), clique em **Novo projeto**.
3. Nome: algo como `analise-youtube`. Organização: "Sem organização". Clique em **Criar**.
4. Confira que o projeto novo está selecionado no topo antes de seguir.

## Parte 2 — Ativar as três APIs

Menu ☰ → **APIs e serviços** → **Biblioteca**. Busque cada uma, abra e clique em **Ativar**:

1. **YouTube Data API v3**
2. **YouTube Analytics API**
3. **YouTube Reporting API**

Cuidado com nomes parecidos. Para conferir: **APIs e serviços** → **APIs e serviços ativados**.

## Parte 3 — Tela de consentimento (Google Auth Platform)

Menu ☰ → **APIs e serviços** → **Tela de consentimento OAuth** (ou **Google Auth Platform**). Se aparecer **Começar**, clique:

1. **Informações do app:** um nome (ex.: `Análise YouTube`) e seu email de suporte.
2. **Público:** **Externo**. ("Interno" só existe para contas Google Workspace.)
3. **Dados de contato:** seu email.
4. Aceite a política de dados do usuário e clique em **Criar**.

Depois, em **Acesso a dados** → **Adicionar ou remover escopos**, marque (use o filtro):

- `https://www.googleapis.com/auth/youtube.readonly`
- `https://www.googleapis.com/auth/yt-analytics.readonly`

Clique em **Atualizar** e depois em **Salvar**. O console pode mostrar um como "confidencial" e o outro como "não confidencial"; tudo bem. Não marque as versões sem `.readonly` nem a de monetização. A tabela de escopos **restritos** deve ficar vazia.

## Parte 4 — Branding e publicação

Para publicar o app, o Google exige página inicial e política de privacidade. Em **Branding** (Informações da marca):

- **Logotipo:** deixe **vazio**. Enviar um logotipo obriga o app a passar pela verificação do Google.
- **Página inicial do app:** `https://github.com/rafaelltlins/mcp-servers/tree/main/packages/mcp-youtube`
- **Política de privacidade:** `https://github.com/rafaelltlins/mcp-servers/blob/main/packages/mcp-youtube/PRIVACY.pt-BR.md`
- **Termos de serviço:** opcional, pode ficar vazio.
- **Domínios autorizados:** `github.com`
- **Dados de contato do desenvolvedor:** seu email. Salve.

Em **Público**:

1. Em **Usuários de teste**, adicione os emails das contas que vão fazer login nos canais.
2. Clique em **Publicar app** e **Confirmar**. O aviso diz que apps com escopos confidenciais precisam de verificação: confirme assim mesmo e **não** envie para verificação. O status passa para **Em produção**, com uma faixa "Seu aplicativo precisa ser verificado" que pode ser ignorada.

**Por que publicar:** em modo de teste o Google invalida o login a cada 7 dias. Em produção sem verificação o login vale até ser revogado. O custo é um aviso no login, **"O Google não verificou este app"** (clique em **Avançado** → **Acessar ...**), e um limite de 100 usuários, que não importa para uso próprio.

## Parte 5 — Criar o cliente OAuth

Em **Clientes** → **Criar cliente**:

1. **Tipo de aplicativo:** **App para computador**.
2. **Nome:** `mcp-youtube`.
3. **"Usar este cliente para um agente com tecnologia de IA": deixe desmarcado.** A opção é para as ferramentas de MCP hospedadas pelo próprio Google. O mcp-youtube roda no seu computador e usa o login padrão de app para computador.
4. Clique em **Criar** e depois em **Baixar JSON**. Guarde o arquivo num lugar seguro, fora de pastas de projeto. O **ID do cliente** termina em `.apps.googleusercontent.com`.

A configuração pode levar de alguns minutos a algumas horas para valer. Se o primeiro login der `invalid_client`, espere e tente de novo.

## Parte 6 — Instalar no cliente MCP

Enquanto o pacote não está no npm, rode a partir de um clone deste repositório:

```bash
git clone https://github.com/rafaelltlins/mcp-servers.git
cd mcp-servers
npm install
npm run build --workspace @rafaelltlins/mcp-youtube
```

Adicione o servidor **no nível do usuário**, para o secret não ir parar numa pasta de projeto. No Claude Code, com o nome do servidor **logo depois de `add`** (a opção `--env` aceita vários valores e engoliria o nome se ele viesse depois):

```bash
claude mcp add youtube --scope user --transport stdio --env YOUTUBE_CLIENT_ID=<id> --env YOUTUBE_CLIENT_SECRET=<secret> -- node "<caminho do clone>/packages/mcp-youtube/dist/index.js"
```

O shell guarda o comando no histórico. No PowerShell, para limpar: `Clear-History; Remove-Item (Get-PSReadLineOption).HistorySavePath`.

Em clientes com configuração JSON (Claude Desktop e outros):

```json
{
  "mcpServers": {
    "youtube": {
      "command": "node",
      "args": ["<caminho do clone>/packages/mcp-youtube/dist/index.js"],
      "env": { "YOUTUBE_CLIENT_ID": "<id>", "YOUTUBE_CLIENT_SECRET": "<secret>" }
    }
  }
}
```

Confira com `claude mcp list` (deve aparecer `youtube: ... ✔ Connected`) e abra uma sessão **nova**: as ferramentas só aparecem em sessões iniciadas depois da instalação.

## Parte 7 — Primeiro canal

Numa sessão nova, peça ao assistente para:

1. `auth_start` com um nome de perfil (ex.: `meu-canal`). O navegador abre: escolha a conta dona do canal e, se ela tiver vários, o canal certo. Passe pelo aviso de app não verificado.
2. `channel_overview` para confirmar que é o canal certo.
3. `reach_setup` **logo no primeiro dia**: o YouTube só gera impressões e CTR a partir daí, com uns 2 dias de atraso, e os dias anteriores podem não vir (já vieram cerca de 30 dias para trás num canal, mas não conte com isso).
4. `snapshot` uma vez por dia numa pasta sua, para montar o histórico.

## Parte 8 — Chave de API para ler comentários (opcional)

A ferramenta `comments` precisa de uma chave de API. O login do canal é só de leitura, e o Google só deixa um login listar comentários com a permissão que também apaga e modera comentários. A chave lê apenas o que é público (os comentários publicados), sem nenhum poder sobre o canal.

1. No mesmo projeto: **APIs e serviços → Credenciais → Criar credenciais → Chave de API**.
2. Na chave criada, **Editar chave → Restrições de API → Restringir chave** e marque só **YouTube Data API v3**. Salve.
3. Acrescente `YOUTUBE_API_KEY` ao `env` do servidor, ao lado do id e do secret, no nível do usuário. No Claude Code, edite o bloco `"youtube"` em `~/.claude.json` (no Windows, `%USERPROFILE%\.claude.json`):

   ```json
   "env": { "YOUTUBE_CLIENT_ID": "<id>", "YOUTUBE_CLIENT_SECRET": "<secret>", "YOUTUBE_API_KEY": "<chave>" }
   ```

   ou remova e adicione de novo: `claude mcp remove youtube --scope user` e o `claude mcp add` da parte 6 com `--env YOUTUBE_API_KEY=<chave>` a mais.
4. Abra uma sessão **nova**. Cada leitura custa 1 unidade da cota a cada 100 comentários.

Comentários retidos para revisão no Studio não aparecem por esse caminho.

## Parte 9 — Acesso de edição (opcional)

Só se você quiser as ferramentas de edição (`video_update`, `caption_upload`, `playlist_save`, `playlist_add`, `captions_list`, `caption_download`):

1. **Tela de consentimento OAuth → Acesso a dados → Adicionar ou remover escopos**, marque `https://www.googleapis.com/auth/youtube.force-ssl` (use o filtro), **Atualizar** e **Salvar**. Ele aparece como "confidencial"; o app continua publicado e não verificado, com o mesmo aviso no login.
2. Peça ao assistente o `auth_start` com o mesmo perfil e `access: "edit"`. Na página do Google, deixe todas as caixas marcadas. O `auth_status` deve mostrar `access: "edit"`.

Perfis autorizados antes continuam funcionando só com leitura. Enviar vídeos não está coberto: o Google deixa privado todo vídeo enviado por um projeto não verificado até passar por uma auditoria.

## Problemas comuns

| Sintoma | Causa e solução |
| --- | --- |
| "Publicar app" desativado | Faltam página inicial e política de privacidade no **Branding** (parte 4) |
| `access_denied` ou "app em teste" no login | A conta não está em **Usuários de teste** e o app não foi publicado (parte 4) |
| Login pedido de novo toda semana | App em modo de teste: publique e refaça o login do perfil |
| `invalid_client` logo depois de criar o cliente | A configuração ainda não propagou: espere alguns minutos |
| `redirect_uri_mismatch` | O cliente não é **App para computador**: crie outro (parte 5) |
| `Invalid environment variable format: youtube` | Nome do servidor depois das opções `--env`: coloque logo depois de `add` |
| Erro 403 "API not enabled" | Falta ativar uma das três APIs (parte 2) |
| Erro 403 no Analytics com a Data API funcionando | A conta do login não é dona do canal nem gerente da conta de marca |
| "authorized_read_only" depois de `access: "edit"` | A tela de consentimento não tem o `youtube.force-ssl`, ou a caixa dele foi desmarcada no login (parte 9) |
| `quotaExceeded` | Cota diária esgotada (10.000 unidades na Data API); volta no dia seguinte, horário do Pacífico |

## Segurança

- O secret fica só na configuração do cliente MCP, no nível do usuário.
- A autorização de cada canal fica em `%APPDATA%\mcp-youtube\profiles\` no Windows (`~/.config/mcp-youtube/profiles/` nos outros sistemas) e nenhuma ferramenta a devolve.
- Para cortar o acesso: <https://myaccount.google.com/permissions> → remover o app; ou, no console, redefinir o secret do cliente.
