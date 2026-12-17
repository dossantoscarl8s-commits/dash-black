// Leitura da Graph API em lote e contagem de leads, usadas por todas as rotas. Só consultas (GET).

const GRAPH_VERSION = process.env.META_API_VERSION || 'v24.0';
// A Meta aceita 50 por lote, mas um lote só responde quando a consulta mais lenta termina. Lotes
// menores, todos ao mesmo tempo, acabam antes e contam o mesmo no limite de chamadas.
const LIMITE_BATCH = 12;

// Campanhas de engajamento com clique para o WhatsApp: só elas entram no CPL.
const TAG_CAMPANHA = '[MENSAGENS]';
const ehMensagens = nome => (nome || '').toUpperCase().includes(TAG_CAMPANHA);

// Tipos de ação contados como lead, em ordem de prioridade (o primeiro encontrado vence,
// para não contar o mesmo lead duas vezes). Pode ser sobrescrito por LEAD_ACTION_TYPES.
const LEAD_TYPES = (process.env.LEAD_ACTION_TYPES ||
  'onsite_conversion.messaging_conversation_started_7d,lead,onsite_conversion.lead_grouped,leadgen_grouped,offsite_conversion.fb_pixel_lead')
  .split(',').map(s => s.trim()).filter(Boolean);

const TIPO_CONVERSA = 'onsite_conversion.messaging_conversation_started_7d';
const TIPO_MSG_3 = 'onsite_conversion.messaging_user_depth_3_message_send';
const TIPO_BLOQUEIO = 'onsite_conversion.messaging_block';

function contarLeads(actions) {
  if (!Array.isArray(actions)) return 0;
  for (const tipo of LEAD_TYPES) {
    const a = actions.find(x => x.action_type === tipo);
    if (a) return Number(a.value) || 0;
  }
  return 0;
}

function valorAcao(actions, tipo) {
  if (!Array.isArray(actions)) return 0;
  const a = actions.find(x => x.action_type === tipo);
  return a ? Number(a.value) || 0 : 0;
}

// Totais de um conjunto de linhas de campanha ou anúncio. O CPL usa só leadsMensagens e gastoMensagens.
function somarLinhas(linhas) {
  const t = { leads: 0, leadsMensagens: 0, gastoMensagens: 0, gasto: 0, conversas: 0, m3: 0, bloqueios: 0 };
  for (const l of linhas) {
    const leads = contarLeads(l.actions), gasto = Number(l.spend) || 0;
    t.leads += leads;
    t.gasto += gasto;
    if (ehMensagens(l.campaign_name)) { t.leadsMensagens += leads; t.gastoMensagens += gasto; }
    t.conversas += valorAcao(l.actions, TIPO_CONVERSA);
    t.m3 += valorAcao(l.actions, TIPO_MSG_3);
    t.bloqueios += valorAcao(l.actions, TIPO_BLOQUEIO);
  }
  return t;
}

const campos = texto => encodeURIComponent(texto);
const periodo = (de, ate) => `time_range=${campos(JSON.stringify({ since: de, until: ate }))}`;
const ATIVAS = campos('["ACTIVE"]');

async function consultarMeta(urls, token) {
  const lotes = [];
  for (let i = 0; i < urls.length; i += LIMITE_BATCH) lotes.push(urls.slice(i, i + LIMITE_BATCH));
  const respostas = await Promise.all(lotes.map(async lote => {
    const body = new URLSearchParams({
      access_token: token,
      include_headers: 'false',
      batch: JSON.stringify(lote.map(relative_url => ({ method: 'GET', relative_url }))),
    });
    const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/`, { method: 'POST', body });
    const json = await r.json();
    if (!Array.isArray(json)) throw new Error(json?.error?.message || 'Resposta inesperada da Meta');
    return json;
  }));
  return respostas.flat();
}

function lerItem(item) {
  let corpo = null;
  try { corpo = item && item.body ? JSON.parse(item.body) : null; } catch (_) {}
  if (!item || item.code !== 200 || !corpo || corpo.error) {
    return { erro: corpo?.error?.message || `Erro HTTP ${item?.code ?? '?'}`, data: null };
  }
  return { erro: null, data: corpo.data || [], cortado: Boolean(corpo.paging?.next) };
}

module.exports = {
  contarLeads, somarLinhas, ehMensagens, campos, periodo, ATIVAS, consultarMeta, lerItem,
};
