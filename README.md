# Painel de leads e orçamento (Meta Ads)

Página estática com rotas serverless no Vercel, sem framework nem dependências.

## Telas
- **Painel**: um card compacto por unidade, com filtro por status e escolha da ordem (padrão: ranking de leads, com a posição no card). O botão da seta abre os detalhes, um card por vez. Atualiza a cada 30 s, só com a aba visível.
- **Chegadas**: lista simples dos leads percebidos neste navegador (hora, unidade e anúncio).
- **Controle Orçamento**: barra do orçamento do período (gasto × tempo decorrido), orçamento diário, alcance e leads por unidade. Orçamento diário e alcance são do último dia do período escolhido.
- **Logs**: atualizações e erros deste navegador.

Atalhos de período na URL: `?periodo=ontem|7dias|mes` ou `?de=AAAA-MM-DD&ate=AAAA-MM-DD`. `?demo` mostra números fictícios.

## Regras dos números
- **Gasto total**: todas as campanhas da conta (`level=account`).
- **CPL**: gasto das campanhas `[MENSAGENS]` ÷ leads dessas mesmas campanhas.
- **Saldo**: orçamento − gasto total da conta desde o início do período.
- **Teto por dia**: saldo ÷ dias restantes, contando hoje.
- **Projeção**: gasto até ontem + média dos 3 últimos dias fechados em cada dia restante (hoje usa o já gasto, se passou da média). Vermelho acima de 115% do orçamento, laranja de 105 a 115%, verde de 95 a 105%, azul abaixo.

## Arquivos
- `middleware.js` e `lib/sessao.js`: login. Tudo exige sessão, menos a tela de entrada e os links rastreados.
- `api/leads.js`, `api/estrategia.js`, `api/orcamentos.js`: consultas à Meta, em lote (`lib/meta.js`). Só leitura.
- `api/historico.js`: resultado por dia de um mês. A tela carrega uma vez e soma os dias, então trocar de período não consulta a Meta de novo.
- `lib/controle.js`: cálculo dos indicadores. `lib/orcamentos.js`: onde os orçamentos ficam salvos (`ler` e `salvar`), hoje a planilha Google dos acessos, em colunas `orc_*`.
- `lib/contas.js`: unidades e contas. `lib/orcamentosIniciais.js`: valores que valem até alguém salvar outros.
- `patos/`, `natal/`, `rastreio.js`, `api/acessos.js`, `planilha/acessos.gs`: links rastreados. Link novo entra também em `lib/links.js`.

## Variáveis de ambiente (Vercel > Settings > Environment Variables)
| Variável | Para quê |
| --- | --- |
| `META_TOKEN` | token da Meta |
| `PLANILHA_URL` | URL `/exec` do Apps Script da planilha |
| `DASH_PASSWORD` | senha única do painel |
| `AUTH_SECRET` | texto aleatório com 16 caracteres ou mais, que assina o cookie |
| `DASH_USER` | opcional: se existir, o login também pede usuário |

Sem `DASH_PASSWORD` e `AUTH_SECRET` ninguém entra. Trocar a senha encerra todas as sessões; sem acesso, a sessão vence em 24 h.
Opcionais: `META_API_VERSION` (padrão v24.0) e `LEAD_ACTION_TYPES`.

## Testar no computador
Crie `.env.local` com as variáveis (não vai para o Git) e rode `npm run dev`. Com `META_FALSA=1`, a Meta e a planilha são simuladas. `npm test` roda os testes.
