// Rota serverless (Vercel): GET /api/estrategia
// Aba Controle Orçamento: orçamento diário, consumido e alcance por unidade.
// Os leads da aba vêm de /api/leads e /api/historico, já carregados pelo Painel.
// É mais pesada que /api/leads, por isso só roda com a tela aberta e fica mais tempo em cache.

const CONTAS = require('../lib/contas');
const { hojeBrasil, dataValida, diasAntes } = require('../lib/datas');
const { campos, periodo, ATIVAS, consultarMeta, lerItem } = require('../lib/meta');
const { protegida } = require('../lib/sessao');

// Orçamento e período mudam pouco e a consulta de conjuntos é a que mais esbarra no limite da
// Meta. Vale por 10 min; se falhar, usa o último resultado conhecido da conta.
const VALIDADE_CONJUNTOS = 10 * 60 * 1000;
let conjuntosGuardados = null;   // {em, porConta: Map(adAccountId → {data} ou {erro})}

// Alcance do dia e dos 7 dias que terminam nele. Só vale no nível da conta: não dá para somar.
const consultasDeAlcance = (id, dia) => [
  `${id}/insights?level=account&${periodo(dia, dia)}&fields=reach`,
  `${id}/insights?level=account&${periodo(diasAntes(dia, 6), dia)}&fields=reach`,
];
const alcances = ([hoje, semana]) => ({ alcanceHoje: numero(hoje.data?.[0]?.reach), alcance7d: numero(semana.data?.[0]?.reach) });

// Três consultas por conta, sempre nesta ordem.
const POR_CONTA = 3;
const consultasDaConta = id => [
  ...consultasDeAlcance(id, hojeBrasil()),
  `${id}/campaigns?effective_status=${ATIVAS}&limit=500&fields=${campos('id,daily_budget,insights.date_preset(today){spend}')}`,
];
const consultaConjuntos = id =>
  `${id}/adsets?effective_status=${ATIVAS}&limit=500&fields=${campos('campaign_id,daily_budget,start_time,end_time')}`;

// Dia encerrado: resultados da data escolhida. A Meta não guarda o orçamento de cada dia, então
// vale o configurado hoje nas campanhas que gastaram naquela data, sem filtrar pelo status atual.
const CACHE_DIA_ENCERRADO = 3600;
const consultasDoDia = (id, data) => [
  ...consultasDeAlcance(id, data),
  `${id}/insights?level=campaign&${periodo(data, data)}&limit=500&fields=campaign_id,spend`,
];
const consultasDeConfiguracao = id => [
  `${id}/campaigns?limit=500&fields=id,daily_budget`,
  `${id}/adsets?limit=500&fields=${campos('campaign_id,daily_budget,start_time,end_time')}`,
];
// A configuração é a mesma para qualquer dia: guardada, trocar de dia faz só as consultas do dia.
let configuracaoGuardada = null;   // {em, itens}

const numero = v => (v != null ? Number(v) : null);

// Conjunto ativo na Meta pode estar agendado ou já encerrado: vale só o que está no período hoje.
function noPeriodo(conjunto, agora) {
  const inicio = Date.parse(conjunto.start_time);
  const fim = Date.parse(conjunto.end_time);
  return !(inicio > agora) && !(fim < agora);
}

// Soma o orçamento diário do que está no período e o gasto dessas campanhas hoje. O orçamento pode
// estar na campanha ou nos conjuntos; a Meta devolve em centavos.
function resumirOrcamento(campanhas, conjuntos, agora = Date.now()) {
  let orcamento = 0, consumido = 0, semDiario = 0;
  const vigentes = conjuntos.filter(s => noPeriodo(s, agora));
  for (const c of campanhas) {
    const daCampanha = vigentes.filter(s => s.campaign_id === c.id);
    if (!daCampanha.length) continue;
    const naCampanha = Number(c.daily_budget) || 0;
    const nosConjuntos = daCampanha.reduce((s, x) => s + (Number(x.daily_budget) || 0), 0);
    const diario = naCampanha || nosConjuntos;
    if (!diario) { semDiario += 1; continue; }
    orcamento += diario / 100;
    consumido += Number(c.insights?.data?.[0]?.spend) || 0;
  }
  return { orcamento, consumido, semDiario, foraDoPeriodo: conjuntos.length - vigentes.length };
}

async function resumirDia(contas, data, token) {
  const guardada = configuracaoGuardada && Date.now() - configuracaoGuardada.em < VALIDADE_CONJUNTOS ? configuracaoGuardada.itens : null;
  const [doDia, configuracao] = await Promise.all([
    consultarMeta(contas.flatMap(c => consultasDoDia(c.adAccountId, data)), token).then(x => x.map(lerItem)),
    guardada || consultarMeta(contas.flatMap(c => consultasDeConfiguracao(c.adAccountId)), token).then(x => x.map(lerItem)),
  ]);
  if (!guardada && !configuracao.some(x => x.erro)) configuracaoGuardada = { em: Date.now(), itens: configuracao };
  const meioDoDia = Date.parse(`${data}T12:00:00-03:00`);

  return contas.map((c, i) => {
    const respostas = doDia.slice(i * POR_CONTA, (i + 1) * POR_CONTA);
    const linhas = respostas[2];
    const [campanhas, conjuntos] = configuracao.slice(i * 2, i * 2 + 2);
    const gastos = new Map((linhas.data || []).map(l => [l.campaign_id, l.spend]));
    const comGasto = (campanhas.data || [])
      .filter(x => gastos.has(x.id))
      .map(x => ({ ...x, insights: { data: [{ spend: gastos.get(x.id) }] } }));
    return {
      unidade: c.unidade,
      ...(campanhas.data && conjuntos.data && linhas.data
        ? resumirOrcamento(comGasto, conjuntos.data, meioDoDia)
        : { orcamento: null, consumido: null, semDiario: null }),
      foraDoPeriodo: null,
      ...alcances(respostas),
      erro: [...respostas, campanhas, conjuntos].find(x => x.erro)?.erro || null,
    };
  });
}

module.exports = protegida(async (req, res) => {
  const token = process.env.META_TOKEN;
  if (!token) {
    res.status(500).json({ erro: 'META_TOKEN não configurado no Vercel.' });
    return;
  }

  const contas = CONTAS.filter(c => c.enabled);
  const data = req.query?.data || null;
  if (data && !dataValida(data)) {
    res.status(400).json({ erro: 'Data inválida.' });
    return;
  }
  if (data) {
    try {
      const unidades = await resumirDia(contas, data, token);
      const cache = unidades.some(u => u.erro) ? 30 : CACHE_DIA_ENCERRADO;
      res.setHeader('Cache-Control', `s-maxage=${cache}`);
      res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades });
    } catch (e) {
      res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
    }
    return;
  }

  const agora = Date.now();
  const conjuntosValidos = conjuntosGuardados && agora - conjuntosGuardados.em < VALIDADE_CONJUNTOS;

  try {
    const itens = await consultarMeta([
      ...contas.flatMap(c => consultasDaConta(c.adAccountId)),
      ...(conjuntosValidos ? [] : contas.map(c => consultaConjuntos(c.adAccountId))),
    ], token);

    if (!conjuntosValidos) {
      const anterior = conjuntosGuardados?.porConta;
      conjuntosGuardados = {
        em: agora,
        porConta: new Map(contas.map((c, i) => {
          const novo = lerItem(itens[contas.length * POR_CONTA + i]);
          return [c.adAccountId, novo.data ? novo : (anterior?.get(c.adAccountId)?.data ? anterior.get(c.adAccountId) : novo)];
        })),
      };
    }

    const unidades = contas.map((c, i) => {
      const respostas = itens.slice(i * POR_CONTA, (i + 1) * POR_CONTA).map(lerItem);
      const campanhas = respostas[2];
      const conjuntos = conjuntosGuardados.porConta.get(c.adAccountId);
      const erro = [...respostas, conjuntos].find(x => x.erro)?.erro || null;

      const orcamento = campanhas.data && conjuntos.data
        ? resumirOrcamento(campanhas.data, conjuntos.data)
        : { orcamento: null, consumido: null, semDiario: null, foraDoPeriodo: null };

      return {
        unidade: c.unidade,
        ...orcamento,
        ...alcances(respostas),
        erro,
      };
    });

    // Resposta com erro fica pouco tempo em cache para não prender a falha por 5 min.
    const cache = unidades.some(u => u.erro) ? 30 : 300;
    res.setHeader('Cache-Control', `s-maxage=${cache}, stale-while-revalidate=60`);
    res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades });
  } catch (e) {
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
