// Rota serverless (Vercel): GET /api/historico?mes=AAAA-MM&ate=AAAA-MM-DD
// Resultado por dia e por unidade dos dias encerrados de um mês. A tela soma os dias do período
// escolhido, então trocar de período não consulta a Meta de novo.
// `ate` é o dia de ontem e só serve para o cache da CDN mudar a cada virada.

const CONTAS = require('../lib/contas');
const { hojeBrasil, ehData, somarDias, diasAntes } = require('../lib/datas');
const { campos, periodo, consultarMeta, lerItem, somarLinhas } = require('../lib/meta');
const { protegida } = require('../lib/sessao');

// Cada consulta cobre poucos dias: responde mais rápido e cabe numa página só.
const DIAS_POR_CONSULTA = 8;
// A Meta ainda ajusta os números nos primeiros dias depois de encerrados.
const DIAS_CONSOLIDANDO = 3;
const CACHE_RECENTE = 's-maxage=1800, stale-while-revalidate=3600';
const CACHE_ANTIGO = 's-maxage=86400, stale-while-revalidate=86400';

function dividir(de, ate) {
  const partes = [];
  for (let d = de; d <= ate; d = somarDias(d, DIAS_POR_CONSULTA)) {
    const fim = somarDias(d, DIAS_POR_CONSULTA - 1);
    partes.push([d, fim < ate ? fim : ate]);
  }
  return partes;
}

function resumirConta(porCampanha, total) {
  const erro = [...porCampanha, total].find(x => x.erro)?.erro || (porCampanha.some(x => x.cortado) && 'Resposta incompleta da Meta') || null;
  if (erro) return { erro, dias: {} };
  const porDia = new Map();
  for (const linha of porCampanha.flatMap(x => x.data)) {
    if (!porDia.has(linha.date_start)) porDia.set(linha.date_start, []);
    porDia.get(linha.date_start).push(linha);
  }
  const gastoConta = new Map(total.data.map(l => [l.date_start, Number(l.spend) || 0]));
  return {
    erro: null,
    dias: Object.fromEntries([...porDia].map(([dia, linhas]) => {
      const { gasto, ...resto } = somarLinhas(linhas);
      return [dia, { ...resto, gastoTotal: gastoConta.get(dia) ?? gasto }];
    })),
  };
}

module.exports = protegida(async (req, res) => {
  const token = process.env.META_TOKEN;
  if (!token) { res.status(500).json({ erro: 'META_TOKEN não configurado no Vercel.' }); return; }

  const ontem = diasAntes(hojeBrasil(), 1);
  const de = `${req.query?.mes}-01`;
  if (!ehData(de) || de > hojeBrasil() || de < diasAntes(ontem, 400)) { res.status(400).json({ erro: 'Mês inválido.' }); return; }
  const fimDoMes = diasAntes(`${somarDias(de, 31).slice(0, 7)}-01`, 1);
  const ate = fimDoMes < ontem ? fimDoMes : ontem;

  const contas = CONTAS.filter(c => c.enabled);
  const partes = dividir(de, ate);   // vazio no dia 1º, quando o mês ainda não tem dia encerrado
  try {
    const itens = partes.length ? await consultarMeta(contas.flatMap(c => [
      ...partes.map(([a, b]) => `${c.adAccountId}/insights?level=campaign&${periodo(a, b)}&time_increment=1&limit=500&fields=${campos('campaign_name,actions,spend')}`),
      `${c.adAccountId}/insights?level=account&${periodo(de, ate)}&time_increment=1&limit=100&fields=spend`,
    ]), token) : [];
    const n = partes.length + 1;
    const unidades = contas.map((c, i) => {
      if (!partes.length) return { unidade: c.unidade, erro: null, dias: {} };
      const respostas = itens.slice(i * n, (i + 1) * n).map(lerItem);
      return { unidade: c.unidade, ...resumirConta(respostas.slice(0, -1), respostas.at(-1)) };
    });
    const recente = ate >= diasAntes(hojeBrasil(), DIAS_CONSOLIDANDO);
    res.setHeader('Cache-Control', unidades.some(u => u.erro) ? 's-maxage=30' : recente ? CACHE_RECENTE : CACHE_ANTIGO);
    res.status(200).json({ ate, unidades });
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ erro: 'Falha ao consultar a Meta: ' + e.message });
  }
});
