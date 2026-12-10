// Rota serverless (Vercel): GET /api/leads
// Leads, gasto total e campanhas ativas de cada conta, numa consulta em lote à Graph API.
// Sem parâmetros traz hoje, por anúncio. Com ?de=AAAA-MM-DD&ate=AAAA-MM-DD, soma o período.
// O token fica só no servidor, na variável de ambiente META_TOKEN.

const CONTAS = require('../lib/contas');
const { hojeBrasil, periodoValido } = require('../lib/datas');
const {
  ehMensagens, contarLeads, valorAcao, campos, periodo, ATIVAS, consultarMeta, lerItem,
  TIPO_CONVERSA, TIPO_MSG_3, TIPO_BLOQUEIO,
} = require('../lib/meta');
const { protegida } = require('../lib/sessao');

// O status das campanhas muda pouco. Consultar a cada 5 min, e não a cada atualização, poupa o
// limite de chamadas da Meta. Se a consulta falhar, vale o último total conhecido da conta.
const VALIDADE_STATUS = 5 * 60 * 1000;
let statusGuardado = null;   // {em, porConta: Map(adAccountId → {ativas} ou {erro})}

// Período encerrado fica 1 h em cache, porque a Meta ainda pode consolidar conversas depois.
const CACHE_ENCERRADO = 3600;

const consultaAtivas = id => `${id}/campaigns?effective_status=${ATIVAS}&fields=id&limit=500`;

function guardarStatus(contas, itens, agora) {
  const anterior = statusGuardado?.porConta;
  statusGuardado = {
    em: agora,
    porConta: new Map(contas.map((c, i) => {
      const { erro, data } = lerItem(itens[i]);
      if (data) return [c.adAccountId, { ativas: data.length }];
      const antigo = anterior?.get(c.adAccountId);
      return [c.adAccountId, antigo?.ativas != null ? antigo : { ativas: null, erro }];
    })),
  };
}

function resumirUnidade(conta, resultados, total, status) {
  const base = { unidade: conta.unidade, campanhasAtivas: status?.ativas ?? null, erroStatus: status?.erro || null };
  if (resultados.erro) return { ...base, leads: null, gastoTotal: null, anuncios: [], erro: resultados.erro };

  const linhas = resultados.data;
  const somar = (lista, f) => lista.reduce((s, l) => s + f(l), 0);
  const gasto = l => Number(l.spend) || 0;
  const leads = l => contarLeads(l.actions);
  const mensagens = linhas.filter(l => ehMensagens(l.campaign_name));
  return {
    ...base,
    leads: somar(linhas, leads),
    leadsMensagens: somar(mensagens, leads),
    gastoMensagens: somar(mensagens, gasto),
    // Total da conta inteira. Se só essa consulta falhar, a soma das campanhas dá o mesmo valor.
    gastoTotal: total.data ? somar(total.data, gasto) : somar(linhas, gasto),
    conversas: somar(linhas, l => valorAcao(l.actions, TIPO_CONVERSA)),
    m3: somar(linhas, l => valorAcao(l.actions, TIPO_MSG_3)),
    bloqueios: somar(linhas, l => valorAcao(l.actions, TIPO_BLOQUEIO)),
    anuncios: linhas.filter(l => l.ad_id && leads(l) > 0).map(l => ({
      id: l.ad_id, nome: l.ad_name || 'Sem nome', conjunto: l.adset_name || null, campanha: l.campaign_name || null, leads: leads(l),
    })),
    erro: null,
  };
}

module.exports = protegida(async (req, res) => {
  const token = process.env.META_TOKEN;
  if (!token) { res.status(500).json({ erro: 'META_TOKEN não configurado no Vercel.' }); return; }

  const hoje = hojeBrasil();
  const { de = hoje, ate = hoje } = req.query || {};
  if (!periodoValido(de, ate)) { res.status(400).json({ erro: 'Período inválido.' }); return; }

  const contas = CONTAS.filter(c => c.enabled);
  const agora = Date.now();
  const atualizarStatus = !(statusGuardado && agora - statusGuardado.em < VALIDADE_STATUS);

  // Só hoje vem por anúncio, para identificar a origem de cada lead que chega.
  const detalhe = de === hoje
    ? `level=ad&fields=${campos('ad_id,ad_name,adset_name,campaign_name,actions,spend')}`
    : `level=campaign&fields=${campos('campaign_name,actions,spend')}`;

  try {
    const itens = await consultarMeta([
      ...contas.map(c => `${c.adAccountId}/insights?${detalhe}&${periodo(de, ate)}&limit=500`),
      ...contas.map(c => `${c.adAccountId}/insights?level=account&${periodo(de, ate)}&fields=spend`),
      ...(atualizarStatus ? contas.map(c => consultaAtivas(c.adAccountId)) : []),
    ], token);
    const n = contas.length;
    if (atualizarStatus) guardarStatus(contas, itens.slice(2 * n), agora);

    const unidades = contas.map((c, i) =>
      resumirUnidade(c, lerItem(itens[i]), lerItem(itens[n + i]), statusGuardado.porConta.get(c.adAccountId)));

    // Cache curto na CDN do Vercel: várias telas abertas dividem a mesma consulta à Meta.
    const encerrado = ate < hoje && !unidades.some(u => u.erro);
    res.setHeader('Cache-Control', encerrado ? `s-maxage=${CACHE_ENCERRADO}` : 's-maxage=25, stale-while-revalidate=5');
    res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades });
  } catch (e) {
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
