// Rota serverless (Vercel): GET /api/leads
// Leads, gasto total e campanhas ativas de cada conta hoje, em lote pela Graph API.
// Vem por anúncio, para identificar a origem de cada lead. Dias encerrados ficam em /api/historico.
// O token fica só no servidor, na variável de ambiente META_TOKEN.

const CONTAS = require('../lib/contas');
const { hojeBrasil } = require('../lib/datas');
const { contarLeads, somarLinhas, campos, periodo, ATIVAS, consultarMeta, lerItem } = require('../lib/meta');
const { protegida } = require('../lib/sessao');

// O status das campanhas muda pouco. Consultar a cada 5 min, e não a cada atualização, poupa o
// limite de chamadas da Meta. Se a consulta falhar, vale o último total conhecido da conta.
const VALIDADE_STATUS = 5 * 60 * 1000;
let statusGuardado = null;   // {em, porConta: Map(adAccountId → {ativas} ou {erro})}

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
  const { gasto, ...resto } = somarLinhas(linhas);
  return {
    ...base,
    ...resto,
    // Total da conta inteira. Se só essa consulta falhar, a soma das campanhas dá o mesmo valor.
    gastoTotal: total.data ? Number(total.data[0]?.spend) || 0 : gasto,
    anuncios: linhas.filter(l => contarLeads(l.actions) > 0).map(l => ({
      id: l.ad_id, nome: l.ad_name || 'Sem nome', campanha: l.campaign_name || null, leads: contarLeads(l.actions),
    })),
    erro: null,
  };
}

module.exports = protegida(async (req, res) => {
  const token = process.env.META_TOKEN;
  if (!token) { res.status(500).json({ erro: 'META_TOKEN não configurado no Vercel.' }); return; }

  // Tela aberta desde a versão anterior, que pedia períodos por aqui.
  if (req.query?.de || req.query?.data) { res.status(400).json({ erro: 'O painel foi atualizado. Recarregue a página.' }); return; }

  const hoje = hojeBrasil();
  const contas = CONTAS.filter(c => c.enabled);
  const agora = Date.now();
  const atualizarStatus = !(statusGuardado && agora - statusGuardado.em < VALIDADE_STATUS);

  try {
    const itens = await consultarMeta([
      ...contas.map(c => `${c.adAccountId}/insights?level=ad&${periodo(hoje, hoje)}&limit=500&fields=${campos('ad_id,ad_name,campaign_name,actions,spend')}`),
      ...contas.map(c => `${c.adAccountId}/insights?level=account&${periodo(hoje, hoje)}&fields=spend`),
      ...(atualizarStatus ? contas.map(c => consultaAtivas(c.adAccountId)) : []),
    ], token);
    const n = contas.length;
    if (atualizarStatus) guardarStatus(contas, itens.slice(2 * n), agora);

    const unidades = contas.map((c, i) =>
      resumirUnidade(c, lerItem(itens[i]), lerItem(itens[n + i]), statusGuardado.porConta.get(c.adAccountId)));

    // Cache curto na CDN do Vercel: várias telas abertas dividem a mesma consulta à Meta.
    res.setHeader('Cache-Control', 's-maxage=25, stale-while-revalidate=30');
    res.status(200).json({ atualizadoEm: new Date().toISOString(), unidades });
  } catch (e) {
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
