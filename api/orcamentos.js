// Rota serverless (Vercel): /api/orcamentos
// GET devolve, por unidade, o orçamento e os indicadores de controle. POST salva orçamentos.
// O gasto é o total da conta, com todas as campanhas.

const CONTAS = require('../lib/contas');
const orcamentos = require('../lib/orcamentos');
const { calcular, primeiroDia } = require('../lib/controle');
const { campos, periodo, consultarMeta, lerItem } = require('../lib/meta');
const { hojeBrasil, ehData, contarDias } = require('../lib/datas');
const { protegida } = require('../lib/sessao');

const MAX_VALOR = 1e6;
const MAX_DIAS = 366;

async function listar(req, res, token) {
  const { valores, aviso } = await orcamentos.ler({ fresco: Boolean(req.query?.t) });
  const contas = CONTAS.filter(c => c.enabled);
  const comOrcamento = contas.filter(c => valores[c.unidade]);
  const agora = Date.now();

  // Uma linha por dia: serve para o gasto do período, a média dos últimos dias e o gasto de hoje.
  const itens = comOrcamento.length ? await consultarMeta(comOrcamento.map(c =>
    `${c.adAccountId}/insights?level=account&${periodo(primeiroDia(valores[c.unidade], agora), hojeBrasil(agora))}&time_increment=1&limit=500&fields=${campos('spend')}`), token) : [];

  const unidades = contas.map(c => {
    const orcamento = valores[c.unidade] || null;
    if (!orcamento) return { unidade: c.unidade, orcamento: null, erro: null };
    const { erro, data } = lerItem(itens[comOrcamento.indexOf(c)]);
    if (erro) return { unidade: c.unidade, orcamento, erro };
    const porDia = Object.fromEntries(data.map(l => [l.date_start, Number(l.spend) || 0]));
    return { unidade: c.unidade, orcamento, ...calcular(orcamento, porDia, agora), erro: null };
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
