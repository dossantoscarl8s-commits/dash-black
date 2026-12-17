// Status do orçamento de uma unidade, só com as campanhas de mensagens.
// Pace do dia: o gasto de hoje comparado com o orçamento diário configurado na Meta (o teto),
// proporcional às horas que já passaram. Sem média nem previsão.
// Para não piscar a cada atualização, o status é calculado na hora cheia (gasto das horas já
// fechadas ÷ teto × horas fechadas / 24) e só troca de faixa passando do limite com folga.
// O período não entra no status: serve só para o saldo e para saber quando recarregar.

const { hojeBrasil, inicioDoDia, somarDias, contarDias } = require('./datas');

// Faixas do pace: gasto de hoje ÷ (teto do dia × parte do dia que passou).
function classificar(razao) {
  if (razao > 1.15) return 'vermelho';
  if (razao > 1.05) return 'laranja';
  if (razao >= 0.95) return 'verde';
  return 'azul';
}

const ORDEM = ['azul', 'verde', 'laranja', 'vermelho'];
const FOLGA = 0.03;

// Troca de faixa só quando o pace passa do limite com folga; senão mantém a anterior.
function comFolga(anterior, razao) {
  const nova = classificar(razao);
  if (!anterior || nova === anterior) return nova;
  const subiu = ORDEM.indexOf(nova) > ORDEM.indexOf(anterior);
  const comMargem = classificar(subiu ? razao - FOLGA : razao + FOLGA);
  const [a, b] = [ORDEM.indexOf(anterior), ORDEM.indexOf(comMargem)];
  return subiu ? ORDEM[Math.max(a, b)] : ORDEM[Math.min(a, b)];
}

// porHora: gasto de mensagens em cada hora de hoje (índice 0 a 23). Percorre as horas fechadas
// até agora, aplicando a folga de uma hora para a outra. Devolve o pace e o status da última.
function paceNaHoraCheia(teto, porHora, horaAtual) {
  let status = null, pace = null, gasto = 0;
  for (let h = 1; h <= horaAtual; h++) {
    gasto += porHora[h - 1] || 0;
    const esperado = teto * h / 24;
    pace = esperado > 0 ? gasto / esperado : null;
    if (pace != null) status = comFolga(status, pace);
  }
  return { pace, status, gastoHoraCheia: gasto, esperadoHoraCheia: teto * horaAtual / 24 };
}

// gasto: gasto da conta no período, até agora (para o saldo).
// diario: {teto, gastoHoje, porHora} das campanhas de mensagens ativas, ou null se não veio.
function calcular({ valor, inicio, fim }, gasto, diario, agora = Date.now()) {
  const hoje = hojeBrasil(agora);
  const situacao = hoje < inicio ? 'futuro' : hoje > fim ? 'encerrado' : 'corrente';
  const total = inicioDoDia(somarDias(fim, 1)) - inicioDoDia(inicio);
  const decorrido = Math.min(1, Math.max(0, (agora - inicioDoDia(inicio)) / total));
  const saldo = valor - gasto;
  const diasRestantes = situacao === 'corrente' ? contarDias(hoje, fim) : situacao === 'futuro' ? contarDias(inicio, fim) : 0;

  const teto = diario?.teto ?? null, gastoHoje = diario?.gastoHoje ?? null;
  const horaAtual = Math.floor((agora - inicioDoDia(hoje)) / 36e5);
  const { pace, status, gastoHoraCheia, esperadoHoraCheia } = teto > 0
    ? paceNaHoraCheia(teto, diario.porHora || [], horaAtual)
    : { pace: null, status: null, gastoHoraCheia: null, esperadoHoraCheia: null };

  return {
    situacao, gasto, saldo, usado: gasto / valor, decorrido, diasRestantes,
    tetoDia: diasRestantes ? Math.max(0, saldo) / diasRestantes : null,
    teto, gastoHoje, horaCheia: horaAtual, gastoHoraCheia, esperadoHoraCheia, pace,
    // Antes da 1h ainda não há hora fechada: aguarda.
    aguardando: teto > 0 && horaAtual < 1,
    status,
  };
}

module.exports = { calcular, classificar, comFolga, paceNaHoraCheia };
