// Onde os orçamentos ficam guardados. O resto do projeto só usa ler() e salvar(), então dá para
// trocar a planilha por outro armazenamento mexendo apenas neste arquivo.
//
// Cada gravação vira uma linha nova na planilha, com link = "orcamento" e uma coluna por unidade
// (ex.: orc_patos = 2912.68|2026-12-01|2026-12-15). Vale o último valor preenchido de cada coluna.

const CONTAS = require('./contas');
const INICIAIS = require('./orcamentosIniciais');
const planilha = require('./planilha');
const { ehData } = require('./datas');

const LINK = 'orcamento';
const REMOVIDO = 'removido';
const VALIDADE = 2 * 60 * 1000;   // a planilha é lenta; entre leituras vale a última
let guardado = null;              // {em, valores}

const coluna = unidade => 'orc_' + unidade.toLowerCase().replace(/[^a-z]+/g, '_');
const codificar = o => (o ? [o.valor, o.inicio, o.fim].join('|') : REMOVIDO);

function decodificar(texto) {
  if (texto === REMOVIDO) return null;
  const [valor, inicio, fim] = String(texto).split('|');
  return Number(valor) > 0 && ehData(inicio) && ehData(fim) ? { valor: Number(valor), inicio, fim } : undefined;
}

async function lerPlanilha() {
  const { colunas, linhas } = await planilha.ler({ link: LINK });
  if (!Array.isArray(colunas) || !Array.isArray(linhas)) {
    throw new Error('o script da planilha está desatualizado: publique de novo o planilha/acessos.gs');
  }
  const valores = { ...INICIAIS };
  for (const { unidade } of CONTAS) {
    const i = colunas.indexOf(coluna(unidade));
    if (i < 0) continue;
    for (const linha of linhas) {
      const o = linha[i] ? decodificar(linha[i]) : undefined;
      if (o !== undefined) valores[unidade] = o;
    }
  }
  return valores;
}

// Devolve {valores: {unidade: {valor, inicio, fim} ou null}, aviso}. Se a planilha falhar, usa o
// último valor conhecido e explica no aviso.
async function ler({ fresco = false } = {}) {
  if (!planilha.configurada()) {
    return { valores: INICIAIS, aviso: 'Orçamentos iniciais. Falta a variável PLANILHA_URL para salvar mudanças.' };
  }
  if (!fresco && guardado && Date.now() - guardado.em < VALIDADE) return { valores: guardado.valores, aviso: null };
  try {
    guardado = { em: Date.now(), valores: await lerPlanilha() };
    return { valores: guardado.valores, aviso: null };
  } catch (e) {
    return guardado
      ? { valores: guardado.valores, aviso: `Orçamentos da última leitura: ${e.message}` }
      : { valores: INICIAIS, aviso: `Mostrando os orçamentos iniciais, sem as mudanças salvas: ${e.message}` };
  }
}

// mudancas: {unidade: {valor, inicio, fim} ou null para remover}. Confere a gravação relendo.
async function salvar(mudancas) {
  if (!planilha.configurada()) throw new Error('falta a variável PLANILHA_URL no Vercel');
  await lerPlanilha();   // um script antigo aceitaria a gravação, mas perderia os valores
  const linha = { link: LINK };
  for (const [unidade, o] of Object.entries(mudancas)) linha[coluna(unidade)] = codificar(o);
  await planilha.gravar(linha);
  const valores = await lerPlanilha();
  guardado = { em: Date.now(), valores };
  const faltou = Object.entries(mudancas).filter(([u, o]) => codificar(valores[u] || null) !== codificar(o)).map(([u]) => u);
  if (faltou.length) throw new Error(`a planilha não guardou: ${faltou.join(', ')}`);
}

module.exports = { ler, salvar };
