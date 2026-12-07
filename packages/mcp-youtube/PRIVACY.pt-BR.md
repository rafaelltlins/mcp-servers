🇺🇸 [English](PRIVACY.md) | 🇧🇷 Português

# Política de privacidade: mcp-youtube

O mcp-youtube é um software de código aberto que roda no seu próprio computador. Ele não tem servidor, conta nem analytics próprios.

## O que ele acessa

Ao autorizar um perfil, você permite que ele leia, pelas APIs oficiais do Google e com permissões só de leitura (`youtube.readonly`, `yt-analytics.readonly`, além do seu email para identificar o perfil):

- os dados públicos do seu canal e os dados dos seus vídeos (títulos, descrições, durações, contadores);
- o YouTube Analytics e os relatórios de alcance do seu canal (visualizações, tempo assistido, retenção, origens de tráfego, impressões, taxa de cliques).

Com essa autorização ele não consegue mudar nada no seu canal. Só se você autorizar um perfil com acesso de edição (`youtube.force-ssl`) as ferramentas de edição podem mudar, quando você pedir, título, descrição, tags, categoria e idiomas de um vídeo, as faixas de legenda dele e as suas playlists. Ele nunca envia nem apaga vídeos.

## Para onde vão os dados

- Os dados trafegam só entre as APIs do Google e o seu computador. Nada é enviado ao autor deste software nem a mais ninguém.
- A sua autorização (refresh token) fica só no seu computador, na pasta de configuração do seu usuário (`%APPDATA%\mcp-youtube` no Windows, `~/.config/mcp-youtube` nos outros sistemas, ou a pasta definida em `YOUTUBE_MCP_HOME`).
- Relatórios e snapshots são gravados só em pastas que você escolhe no seu computador.
- O assistente de IA ao qual você o conecta recebe os dados que você pedir, sob os termos desse assistente.

## Removendo o acesso

- Remova um perfil com a ferramenta `auth_remove` ou apagando o arquivo dele na pasta acima.
- Revogue a autorização quando quiser em <https://myaccount.google.com/permissions>.

## Google e YouTube

Este software usa os Serviços de API do YouTube. Ao usá-lo você também concorda com os [Termos de Serviço do YouTube](https://www.youtube.com/t/terms), e o Google trata seus dados conforme a [Política de Privacidade do Google](https://policies.google.com/privacy). O uso das informações recebidas das APIs do Google segue a [Política de Dados do Usuário dos Serviços de API do Google](https://developers.google.com/terms/api-services-user-data-policy), incluindo os requisitos de Uso Limitado.

## Contato

Abra uma issue em <https://github.com/rafaelltlins/mcp-servers/issues>.
