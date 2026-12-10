// Acesso à planilha Google do projeto, pelo Apps Script de planilha/acessos.gs.
// A URL /exec do app da Web fica só no Vercel, na variável PLANILHA_URL.

const configurada = () => Boolean(process.env.PLANILHA_URL);

async function chamar(busca, opcoes) {
  const r = await fetch((process.env.PLANILHA_URL || '') + busca, { ...opcoes, signal: AbortSignal.timeout(20000) });
  const corpo = await r.text();
  try { return JSON.parse(corpo); } catch (_) { throw new Error(`a planilha não respondeu como esperado (${r.status})`); }
}

const ler = busca => chamar('?' + new URLSearchParams(busca));

async function gravar(linha) {
  const r = await chamar('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(linha) });
  if (!r.ok) throw new Error('a planilha não confirmou a gravação');
}

module.exports = { configurada, ler, gravar };
