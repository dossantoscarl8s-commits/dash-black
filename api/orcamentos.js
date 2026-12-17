// Rota serverless (Vercel): /api/orcamentos
// GET devolve, por unidade, o orçamento e os indicadores de controle. POST salva orçamentos.
// Status: pace do dia das campanhas de mensagens contra o orçamento diário configurado na Meta.
// O período serve para o saldo, com o gasto total da conta.

const CONTAS = require('../lib/contas');
const orcamentos = require('../lib/orcamentos');
const { calcular } = require('../lib/controle');
const { campos, periodo, ATIVAS, consultarMeta, lerItem, ehMensagens } = require('../lib/meta');
const { resumirOrcamento } = require('../lib/diario');
const { hojeBrasil, ehData, contarDias } = require('../lib/datas');
const { protegida } = require('../lib/sessao');

const MAX_VALOR = 1e6;
const MAX_DIAS = 366;

// Os conjuntos mudam pouco e é a consulta mais pesada: vale por 10 min, como na aba Controle.
const VALIDADE_CONJUNTOS = 10 * 60 * 1000;
const conjuntosGuardados = new Map();   // adAccountId → {em, data}

const consultaSaldo = (id, inicio, ate) => `${id}/insights?level=account&${periodo(inicio, ate)}&fields=spend`;
const consultaCampanhas = id => `${id}/campaigns?effective_status=${ATIVAS}&limit=500&fields=${campos('id,name,daily_budget,insights.date_preset(today){spend}')}`;
// Gasto de hoje por hora, só das campanhas de mensagens, no fuso da conta.
const HORA = 'hourly_stats_aggregated_by_advertiser_time_zone';
const FILTRO_MENSAGENS = campos(JSON.stringify([{ field: 'campaign.name', operator: 'CONTAIN', value: '[MENSAGENS]' }]));
const consultaHoras = (id, hoje) => `${id}/insights?level=account&${periodo(hoje, hoje)}&breakdowns=${HORA}&filtering=${FILTRO_MENSAGENS}&limit=50&fields=spend`;
const consultaConjuntos = id => `${id}/adsets?effective_status=${ATIVAS}&limit=500&fields=${campos('campaign_id,daily_budget,start_time,end_time')}`;

async function listar(req, res, token) {
  const { valores, aviso } = await orcamentos.ler({ fresco: Boolean(req.query?.t) });
  const contas = CONTAS.filter(c => c.enabled);
  const agora = Date.now(), hoje = hojeBrasil(agora);
  const comOrcamento = contas.filter(c => valores[c.unidade]);
  const conjuntoValido = c => Date.now() - (conjuntosGuardados.get(c.adAccountId)?.em || 0) < VALIDADE_CONJUNTOS;

  // Por conta: gasto no período (saldo), campanhas ativas com orçamento diário e gasto de hoje,
  // e os conjuntos quando o guardado venceu.
  const consultas = [], pos = new Map();
  for (const c of comOrcamento) {
    const { inicio, fim } = valores[c.unidade];
    const p = {};
    if (inicio <= hoje) { p.saldo = consultas.length; consultas.push(consultaSaldo(c.adAccountId, inicio, fim < hoje ? fim : hoje)); }
    p.campanhas = consultas.length; consultas.push(consultaCampanhas(c.adAccountId));
    p.horas = consultas.length; consultas.push(consultaHoras(c.adAccountId, hoje));
    if (!conjuntoValido(c)) { p.conjuntos = consultas.length; consultas.push(consultaConjuntos(c.adAccountId)); }
    pos.set(c, p);
  }
  const itens = consultas.length ? (await consultarMeta(consultas, token)).map(lerItem) : [];

  const unidades = contas.map(c => {
    const orcamento = valores[c.unidade] || null;
    if (!orcamento) return { unidade: c.unidade, orcamento: null, erro: null };
    const p = pos.get(c);
    if (p.conjuntos != null && itens[p.conjuntos].data) conjuntosGuardados.set(c.adAccountId, { em: agora, data: itens[p.conjuntos].data });
    const saldo = p.saldo != null ? itens[p.saldo] : { data: [] };
    const campanhas = itens[p.campanhas];
    const conjuntos = conjuntosGuardados.get(c.adAccountId) || itens[p.conjuntos];
    const horas = itens[p.horas];
    const erro = [saldo, campanhas, conjuntos, horas].find(x => x?.erro)?.erro;
    if (erro || !conjuntos?.data) return { unidade: c.unidade, orcamento, erro: erro || 'sem resposta da Meta' };

    const gasto = Number(saldo.data[0]?.spend) || 0;
    // Só as campanhas de mensagens entram no teto e no gasto de hoje.
    const mensagens = campanhas.data.filter(x => ehMensagens(x.name));
    const { orcamento: teto, consumido: gastoHoje } = resumirOrcamento(mensagens, conjuntos.data, agora);
    const porHora = Array(24).fill(0);
    for (const l of horas.data) porHora[parseInt(String(l[HORA]), 10) || 0] += Number(l.spend) || 0;
    return { unidade: c.unidade, orcamento, ...calcular(orcamento, gasto, { teto, gastoHoje, porHora }, agora), erro: null };
  });

  res.setHeader('Cache-Control', 's-maxage=25, stale-while-revalidate=5');
  res.status(200).json({ atualizadoEm: new Date(agora).toISOString(), aviso, unidades });
}

// Confere o que veio da tela e devolve {mudancas} ou {erro}.
function validar(corpo) {
  const lista = corpo?.orcamentos;
  if (!Array.isArray(lista) || !lista.length || lista.length > CONTAS.length) return { erro: 'Nada para salvar.' };
  const mudancas = {};
  for (const o of lista) {
    if (!CONTAS.some(c => c.unidade === o?.unidade)) return { erro: 'Unidade desconhecida.' };
    if (o.valor == null) { mudancas[o.unidade] = null; continue; }
    const valor = typeof o.valor === 'number' ? Math.round(o.valor * 100) / 100 : NaN;
    if (!(valor > 0 && valor <= MAX_VALOR)) return { erro: `${o.unidade}: valor inválido.` };
    if (!ehData(o.inicio) || !ehData(o.fim)) return { erro: `${o.unidade}: informe as datas de início e fim.` };
    if (o.fim < o.inicio) return { erro: `${o.unidade}: o fim vem antes do início.` };
    if (contarDias(o.inicio, o.fim) > MAX_DIAS || Math.abs(contarDias(o.inicio, hojeBrasil())) > 2 * MAX_DIAS) {
      return { erro: `${o.unidade}: período longo demais.` };
    }
    mudancas[o.unidade] = { valor, inicio: o.inicio, fim: o.fim };
  }
  return { mudancas };
}

async function salvar(req, res) {
  let corpo;
  try { corpo = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
  catch (_) { res.status(400).json({ erro: 'Corpo inválido.' }); return; }
  const { mudancas, erro } = validar(corpo);
  if (erro) { res.status(400).json({ erro }); return; }
  try {
    await orcamentos.salvar(mudancas);
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(502).json({ erro: 'Não foi possível salvar: ' + e.message });
  }
}

module.exports = protegida(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') { await salvar(req, res); return; }
  if (req.method !== 'GET') { res.status(405).json({ erro: 'Método não permitido.' }); return; }
  const token = process.env.META_TOKEN;
  if (!token) { res.status(500).json({ erro: 'META_TOKEN não configurado no Vercel.' }); return; }
  try {
    await listar(req, res, token);
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
