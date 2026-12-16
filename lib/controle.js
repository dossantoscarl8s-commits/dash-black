// Indicadores de controle do orçamento de uma unidade, a partir do gasto diário da conta inteira.

const { hojeBrasil, inicioDoDia, somarDias, diasAntes, contarDias } = require('./datas');

const DIAS_MEDIA = 3;

// Faixas da projeção sobre o orçamento.
function classificar(razao) {
  if (razao > 1.15) return 'vermelho';
  if (razao > 1.05) return 'laranja';
  if (razao >= 0.95) return 'verde';
  return 'azul';
}

// Primeiro dia que precisa vir da Meta: o início do período ou os dias da média, o que for antes.
function primeiroDia({ inicio }, agora = Date.now()) {
  const media = diasAntes(hojeBrasil(agora), DIAS_MEDIA);
  return inicio < media ? inicio : media;
}

// porDia: {AAAA-MM-DD: gasto}. Dia sem entrega não vem da Meta e conta como zero.
function calcular({ valor, inicio, fim }, porDia, agora = Date.now()) {
  const hoje = hojeBrasil(agora);
  const somar = (de, ate) => Object.entries(porDia).reduce((s, [d, g]) => (d >= de && d <= ate ? s + g : s), 0);

  const gasto = somar(inicio, fim);
  const saldo = valor - gasto;
  const media = somar(diasAntes(hoje, DIAS_MEDIA), diasAntes(hoje, 1)) / DIAS_MEDIA;
  const situacao = hoje < inicio ? 'futuro' : hoje > fim ? 'encerrado' : 'corrente';

  const total = inicioDoDia(somarDias(fim, 1)) - inicioDoDia(inicio);
  const decorrido = Math.min(1, Math.max(0, (agora - inicioDoDia(inicio)) / total));

  // Dias restantes contam hoje. O dia de hoje é estimado pelo já gasto mais a média no que falta
  // dele: cedo pesa a média, e conforme as horas passam pesa o ritmo real de hoje. Essa estimativa
  // vale também para os dias que faltam, então a previsão acompanha o dia ao longo do período.
  let diasRestantes = 0, projecao = gasto, estimativaHoje = null;
  if (situacao === 'corrente') {
    diasRestantes = contarDias(hoje, fim);
    const gastoHoje = porDia[hoje] || 0;
    const fracaoDia = Math.min(1, Math.max(0, (agora - inicioDoDia(hoje)) / 864e5));
    estimativaHoje = gastoHoje + media * (1 - fracaoDia);
    projecao = (gasto - gastoHoje) + estimativaHoje * diasRestantes;
  } else if (situacao === 'futuro') {
    diasRestantes = contarDias(inicio, fim);
    projecao = media * diasRestantes;
  }

  return {
    situacao, gasto, saldo, usado: gasto / valor, decorrido, diasRestantes, media, estimativaHoje, projecao,
    tetoDia: diasRestantes ? Math.max(0, saldo) / diasRestantes : null,
    status: classificar(projecao / valor),
  };
}

module.exports = { calcular, classificar, primeiroDia };
