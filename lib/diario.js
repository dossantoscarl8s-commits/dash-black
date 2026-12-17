// Orçamento diário configurado na Meta e gasto de hoje, a partir das campanhas e conjuntos ativos.

// Conjunto ativo na Meta pode estar agendado ou já encerrado: vale só o que está no período hoje.
function noPeriodo(conjunto, agora) {
  const inicio = Date.parse(conjunto.start_time);
  const fim = Date.parse(conjunto.end_time);
  return !(inicio > agora) && !(fim < agora);
}

// Soma o orçamento diário do que está no período e o gasto dessas campanhas hoje. O orçamento pode
// estar na campanha ou nos conjuntos; a Meta devolve em centavos.
function resumirOrcamento(campanhas, conjuntos, agora = Date.now()) {
  let orcamento = 0, consumido = 0, semDiario = 0;
  const vigentes = conjuntos.filter(s => noPeriodo(s, agora));
  for (const c of campanhas) {
    const daCampanha = vigentes.filter(s => s.campaign_id === c.id);
    if (!daCampanha.length) continue;
    const naCampanha = Number(c.daily_budget) || 0;
    const nosConjuntos = daCampanha.reduce((s, x) => s + (Number(x.daily_budget) || 0), 0);
    const diario = naCampanha || nosConjuntos;
    if (!diario) { semDiario += 1; continue; }
    orcamento += diario / 100;
    consumido += Number(c.insights?.data?.[0]?.spend) || 0;
  }
  return { orcamento, consumido, semDiario, foraDoPeriodo: conjuntos.length - vigentes.length };
}

module.exports = { noPeriodo, resumirOrcamento };
