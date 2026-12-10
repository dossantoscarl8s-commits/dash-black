// Datas no horário de Brasília, sempre como texto AAAA-MM-DD.

const DIA_MS = 864e5;
const MAX_DIAS = 100;   // maior período aceito na consulta de leads

const hojeBrasil = (agora = Date.now()) => new Date(agora - 3 * 3600 * 1000).toISOString().slice(0, 10);
const inicioDoDia = data => Date.parse(`${data}T00:00:00-03:00`);

// Recusa também datas que não existem, como 2026-02-31.
function ehData(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

const dataValida = v => ehData(v) && v < hojeBrasil();

function somarDias(data, n) {
  return new Date(Date.parse(`${data}T12:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
}
const diasAntes = (data, n) => somarDias(data, -n);

// Quantos dias há de `de` até `ate`, contando os dois.
const contarDias = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / DIA_MS) + 1;

const periodoValido = (de, ate) =>
  ehData(de) && ehData(ate) && de <= ate && ate <= hojeBrasil() && contarDias(de, ate) <= MAX_DIAS;

module.exports = { hojeBrasil, inicioDoDia, ehData, dataValida, somarDias, diasAntes, contarDias, periodoValido };
