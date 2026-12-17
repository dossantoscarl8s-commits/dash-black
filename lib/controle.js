// Status do orçamento de uma unidade, só com as campanhas de mensagens.
// Pace do dia: o gasto de hoje comparado com o orçamento diário configurado na Meta (o teto),
// proporcional às horas que já passaram. Sem média nem previsão.
// O período não entra no status: serve só para o saldo e para saber quando recarregar.

const { hojeBrasil, inicioDoDia, somarDias, contarDias } = require('./datas');

// Faixas do pace: gasto de hoje ÷ (teto do dia × parte do dia que passou).
function classificar(razao) {
  if (razao > 1.15) return 'vermelho';
  if (razao > 1.05) return 'laranja';
  if (razao >= 0.95) return 'verde';
  return 'azul';
}

// gasto: gasto da conta no período, até agora (para o saldo).
// diario: {teto, gastoHoje} das campanhas de mensagens ativas, ou null se não veio.
function calcular({ valor, inicio, fim }, gasto, diario, agora = Date.now()) {
  const hoje = hojeBrasil(agora);
  const situacao = hoje < inicio ? 'futuro' : hoje > fim ? 'encerrado' : 'corrente';
  const total = inicioDoDia(somarDias(fim, 1)) - inicioDoDia(inicio);
  const decorrido = Math.min(1, Math.max(0, (agora - inicioDoDia(inicio)) / total));
  const saldo = valor - gasto;
  const diasRestantes = situacao === 'corrente' ? contarDias(hoje, fim) : situacao === 'futuro' ? contarDias(inicio, fim) : 0;

  const teto = diario?.teto ?? null, gastoHoje = diario?.gastoHoje ?? null;
  const fracaoDia = Math.min(1, Math.max(0, (agora - inicioDoDia(hoje)) / 864e5));
  const esperadoHoje = teto != null ? teto * fracaoDia : null;
  const pace = esperadoHoje > 0 ? gastoHoje / esperadoHoje : null;

  return {
    situacao, gasto, saldo, usado: gasto / valor, decorrido, diasRestantes,
    tetoDia: diasRestantes ? Math.max(0, saldo) / diasRestantes : null,
    teto, gastoHoje, esperadoHoje, pace,
    status: pace == null ? null : classificar(pace),
  };
}

module.exports = { calcular, classificar };
