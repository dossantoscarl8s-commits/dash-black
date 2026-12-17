// Meta e planilha simuladas na memória, para testar sem token e sem tocar em nada real.
// Os dados são {adAccountId: {'AAAA-MM-DD': [{campanha, conjunto, anuncio, id, gasto, leads}]}}.
// SIMULACAO_DADOS pode apontar para um JSON nesse formato; sem ele, são números inventados.

const fs = require('node:fs');
const CONTAS = require('../lib/contas');
const { hojeBrasil, diasAntes } = require('../lib/datas');

const CONVERSA = 'onsite_conversion.messaging_conversation_started_7d';
const TIPOS = ['[MENSAGENS] Público A', '[MENSAGENS] Público B', '[GV]', 'RECONHECIMENTO'];

function inventar() {
  const hoje = hojeBrasil();
  return Object.fromEntries(CONTAS.map((c, i) => [c.adAccountId, Object.fromEntries(Array.from({ length: 30 }, (_, d) => [
    diasAntes(hoje, d),
    TIPOS.map((campanha, t) => ({
      id: `${i}${t}`, campanha, conjunto: `Conjunto ${t + 1}`, anuncio: `Vídeo ${t + 1}`,
      gasto: t < 2 ? 60 + ((i * 7 + d * 3) % 50) : 12, leads: t < 2 ? (i + d + t) % 7 : 0,
    })),
  ]))]));
}

const estado = { dados: null, linhas: [], colunas: ['data', 'link'], chamadas: [], falhar: new Set() };

const acoes = leads => (leads ? [{ action_type: CONVERSA, value: String(leads) }] : undefined);

function agrupar(linhas, chave) {
  const grupos = new Map();
  for (const l of linhas) {
    const g = grupos.get(l[chave]) || { ...l, gasto: 0, leads: 0 };
    g.gasto += l.gasto; g.leads += l.leads;
    grupos.set(l[chave], g);
  }
  return [...grupos.values()];
}

function responderMeta(relativa) {
  const url = new URL(relativa, 'https://meta/');
  const [, conta, recurso] = url.pathname.split('/');
  const p = url.searchParams;
  if (estado.falhar.has(conta)) return { code: 400, body: JSON.stringify({ error: { message: 'Falha simulada' } }) };
  const dias = estado.dados[conta] || {};
  const entre = (de, ate) => Object.entries(dias).filter(([d]) => d >= de && d <= ate).sort();
  const hoje = hojeBrasil();
  const campanhas = [...new Set(entre(hoje, hoje).flatMap(([, l]) => l.map(x => x.campanha)))];
  const gastoHoje = nome => entre(hoje, hoje).flatMap(([, l]) => l).filter(x => x.campanha === nome).reduce((s, x) => s + x.gasto, 0);
  let data;
  if (recurso === 'campaigns') data = campanhas.map(n => ({ id: n, name: n, daily_budget: '12000', insights: { data: [{ spend: String(gastoHoje(n)) }] } }));
  else if (recurso === 'adsets') data = campanhas.map(n => ({ campaign_id: n, start_time: '2026-01-01T00:00:00-0300' }));
  else if (recurso === 'ads') {
    data = entre(hoje, hoje).flatMap(([, l]) => l).map(x => ({ id: x.id, name: x.anuncio, campaign_id: x.campanha, insights: { data: [{ spend: String(x.gasto), impressions: '1000', ctr: '1.2', actions: acoes(x.leads) }] } }));
  } else {
    const { since, until } = JSON.parse(p.get('time_range'));
    const periodo = entre(since, until);
    const linhas = periodo.flatMap(([, l]) => l);
    const gasto = lista => lista.reduce((s, x) => s + x.gasto, 0).toFixed(2);
    if (p.get('breakdowns')) {
      // Tudo na hora 00, só campanhas de mensagens (o filtro da consulta).
      const msg = linhas.filter(x => x.campanha.toUpperCase().includes('[MENSAGENS]'));
      data = msg.length ? [{ [p.get('breakdowns')]: '00:00:00 - 00:59:59', spend: gasto(msg) }] : [];
    } else if (p.get('time_increment') && p.get('level') === 'campaign') {
      data = periodo.flatMap(([d, l]) => agrupar(l, 'campanha').map(x => ({ date_start: d, campaign_name: x.campanha, spend: x.gasto.toFixed(2), actions: acoes(x.leads) })));
    } else if (p.get('time_increment')) data = periodo.map(([d, l]) => ({ date_start: d, spend: gasto(l) }));
    else if (p.get('level') === 'account') data = linhas.length ? [{ spend: gasto(linhas), reach: String(linhas.length * 100) }] : [];
    else {
      data = agrupar(linhas, p.get('level') === 'ad' ? 'id' : 'campanha').map(x => ({
        ...(p.get('level') === 'ad' ? { ad_id: x.id, ad_name: x.anuncio, adset_name: x.conjunto } : {}),
        campaign_id: x.campanha, campaign_name: x.campanha, spend: x.gasto.toFixed(2), actions: acoes(x.leads),
      }));
    }
  }
  return { code: 200, body: JSON.stringify({ data }) };
}

// Mesmo comportamento de planilha/acessos.gs.
function responderPlanilha(url, opcoes) {
  if (opcoes?.method === 'POST') {
    const d = { ...JSON.parse(opcoes.body), data: new Date().toISOString() };
    for (const c of Object.keys(d)) if (!estado.colunas.includes(c) && /^[a-z_]{1,30}$/.test(c) && estado.colunas.length < 60) estado.colunas.push(c);
    estado.linhas.push(estado.colunas.map(c => (d[c] ? String(d[c]).slice(0, 200) : '')));
    return { ok: true };
  }
  const link = url.searchParams.get('link');
  return { colunas: estado.colunas, linhas: estado.linhas.filter(l => l[1] === link) };
}

function instalar(dados) {
  const arquivo = process.env.SIMULACAO_DADOS;
  estado.dados = dados || (arquivo ? JSON.parse(fs.readFileSync(arquivo, 'utf8')) : inventar());
  process.env.META_TOKEN = 'simulado';
  process.env.PLANILHA_URL = 'https://planilha.test/exec';
  const original = globalThis.fetch;
  globalThis.fetch = async (alvo, opcoes) => {
    const url = new URL(String(alvo));
    if (url.hostname === 'graph.facebook.com') {
      const lote = JSON.parse(opcoes.body.get('batch'));
      estado.chamadas.push(...lote);
      // SIMULACAO_ATRASO imita a demora da Meta, em ms por lote.
      if (process.env.SIMULACAO_ATRASO) await new Promise(ok => setTimeout(ok, Number(process.env.SIMULACAO_ATRASO)));
      if (lote.length > 50) return Response.json({ error: { message: 'Too many requests in batch' } });
      return Response.json(lote.map(x => responderMeta(x.relative_url)));
    }
    if (url.hostname === 'planilha.test') return Response.json(responderPlanilha(url, opcoes));
    return original(alvo, opcoes);
  };
  return estado;
}

module.exports = { instalar, estado };
