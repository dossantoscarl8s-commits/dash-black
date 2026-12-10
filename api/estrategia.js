// Rota serverless (Vercel): GET /api/estrategia
// Aba Controle Orçamento: orçamento diário consumido, alcance e leads por unidade e resultado por anúncio.
// É mais pesada que /api/leads, por isso só roda com a tela aberta e fica mais tempo em cache.

const CONTAS = require('../lib/contas');
const { hojeBrasil, dataValida, diasAntes } = require('../lib/datas');
const {
  ehMensagens, contarLeads, valorAcao, campos, periodo, ATIVAS, consultarMeta, lerItem, TIPO_CONVERSA, TIPO_MSG_3,
} = require('../lib/meta');
const { protegida } = require('../lib/sessao');

// Orçamento e período mudam pouco e a consulta de conjuntos é a que mais esbarra no limite da
// Meta. Vale por 10 min; se falhar, usa o último resultado conhecido da conta.
const VALIDADE_CONJUNTOS = 10 * 60 * 1000;
let conjuntosGuardados = null;   // {em, porConta: Map(adAccountId → {data} ou {erro})}

// Alcance e leads do dia e dos 7 dias que terminam nele, iguais ao vivo e em dia encerrado. O alcance
// só vale no nível da conta (não dá para somar); os leads vêm por campanha, como no Painel.
const consultasDeResultado = (id, dia) => {
  const hoje = periodo(dia, dia), semana = periodo(diasAntes(dia, 6), dia);
  return [
    `${id}/insights?level=account&${hoje}&fields=reach`,
    `${id}/insights?level=account&${semana}&fields=reach`,
    `${id}/insights?level=campaign&${hoje}&limit=500&fields=actions`,
    `${id}/insights?level=campaign&${semana}&limit=500&fields=actions`,
  ];
};

function resumirResultado([hoje, semana, leadsHoje, leads7d]) {
  const alcance = x => numero(x.data?.[0]?.reach);
  const leads = x => (x.data ? x.data.reduce((s, l) => s + contarLeads(l.actions), 0) : null);
  return { alcanceHoje: alcance(hoje), leadsHoje: leads(leadsHoje), alcance7d: alcance(semana), leads7d: leads(leads7d) };
}

// Seis consultas por conta, sempre nesta ordem.
const POR_CONTA = 6;
const consultasDaConta = id => [
  ...consultasDeResultado(id, hojeBrasil()),
  `${id}/campaigns?effective_status=${ATIVAS}&limit=500&fields=${campos('id,name,daily_budget,insights.date_preset(today){spend}')}`,
  `${id}/ads?effective_status=${ATIVAS}&limit=300&fields=${campos('id,name,campaign_id,insights.date_preset(today){spend,impressions,ctr,actions}')}`,
];
const consultaConjuntos = id =>
  `${id}/adsets?effective_status=${ATIVAS}&limit=500&fields=${campos('campaign_id,daily_budget,start_time,end_time')}`;

// Dia encerrado: resultados da data escolhida. A Meta não guarda o orçamento de cada dia, então
// vale o configurado hoje nas campanhas que gastaram naquela data, sem filtrar pelo status atual.
const CACHE_DIA_ENCERRADO = 3600;
const consultasDoDia = (id, data) => [
  ...consultasDeResultado(id, data),
  `${id}/insights?level=ad&${periodo(data, data)}&limit=500&fields=${campos('ad_id,ad_name,campaign_id,campaign_name,spend,impressions,ctr,actions')}`,
  `${id}/campaigns?limit=500&fields=${campos('id,name,daily_budget')}`,
  `${id}/adsets?limit=500&fields=${campos('campaign_id,daily_budget,start_time,end_time')}`,
];
const POR_CONTA_DIA = 7;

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

function resumirAnuncio(id, nome, row, unidade, campanha) {
  if (!row) return null;
  return {
    id,
    nome: nome || 'Sem nome',
    unidade,
    campanha,
    gasto: Number(row.spend) || 0,
    impressoes: Number(row.impressions) || 0,
    ctr: numero(row.ctr),
    conversas: valorAcao(row.actions, TIPO_CONVERSA),
    m3: valorAcao(row.actions, TIPO_MSG_3),
  };
}

async function resumirDia(contas, data, token) {
  const itens = await consultarMeta(contas.flatMap(c => consultasDoDia(c.adAccountId, data)), token);
  const meioDoDia = Date.parse(`${data}T12:00:00-03:00`);
  const anuncios = [];

  const unidades = contas.map((c, i) => {
    const respostas = itens.slice(i * POR_CONTA_DIA, (i + 1) * POR_CONTA_DIA).map(lerItem);
    const [linhas, campanhas, conjuntos] = respostas.slice(4);
    const erro = respostas.find(x => x.erro)?.erro || null;

    const gastos = new Map();
    for (const row of linhas.data || []) {
      gastos.set(row.campaign_id, (gastos.get(row.campaign_id) || 0) + (Number(row.spend) || 0));
      if (!ehMensagens(row.campaign_name)) continue;
      const anuncio = resumirAnuncio(row.ad_id, row.ad_name, row, c.unidade, row.campaign_name);
      if (anuncio) anuncios.push(anuncio);
    }

    const comGasto = (campanhas.data || [])
      .filter(x => gastos.has(x.id))
      .map(x => ({ ...x, insights: { data: [{ spend: gastos.get(x.id) }] } }));
    const orcamento = campanhas.data && conjuntos.data && linhas.data
      ? resumirOrcamento(comGasto, conjuntos.data, meioDoDia)
      : { orcamento: null, consumido: null, semDiario: null };

    return {
      unidade: c.unidade,
      adAccountId: c.adAccountId,
      ...orcamento,
      foraDoPeriodo: null,
      ...resumirResultado(respostas),
      erro,
    };
  });
  return { unidades, anuncios };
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
      const { unidades, anuncios } = await resumirDia(contas, data, token);
      const cache = unidades.some(u => u.erro) ? 30 : CACHE_DIA_ENCERRADO;
      res.setHeader('Cache-Control', `s-maxage=${cache}`);
      res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades, anuncios });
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
    const anuncios = [];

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
      const [campanhas, ads] = respostas.slice(4);
      const conjuntos = conjuntosGuardados.porConta.get(c.adAccountId);
      const erro = [...respostas, conjuntos].find(x => x.erro)?.erro || null;

      if (campanhas.data && ads.data) {
        const porId = new Map(campanhas.data.map(x => [x.id, x]));
        for (const ad of ads.data) {
          const campanha = porId.get(ad.campaign_id);
          if (!campanha || !ehMensagens(campanha.name)) continue;
          const anuncio = resumirAnuncio(ad.id, ad.name, ad.insights?.data?.[0], c.unidade, campanha.name);
          if (anuncio) anuncios.push(anuncio);
        }
      }

      const orcamento = campanhas.data && conjuntos.data
        ? resumirOrcamento(campanhas.data, conjuntos.data)
        : { orcamento: null, consumido: null, semDiario: null, foraDoPeriodo: null };

      return {
        unidade: c.unidade,
        adAccountId: c.adAccountId,
        ...orcamento,
        ...resumirResultado(respostas),
        erro,
      };
    });

    // Resposta com erro fica pouco tempo em cache para não prender a falha por 5 min.
    const cache = unidades.some(u => u.erro) ? 30 : 300;
    res.setHeader('Cache-Control', `s-maxage=${cache}, stale-while-revalidate=60`);
    res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades, anuncios });
  } catch (e) {
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
