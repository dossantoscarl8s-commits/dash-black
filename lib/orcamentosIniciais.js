// Orçamentos da primeira quinzena de dezembro. Valem até alguém salvar outro valor no painel.
const [inicio, fim] = ['2026-12-01', '2026-12-15'];
const VALORES = {
  'PATOS': 2912.68, 'CARUARU': 3377.53, 'F. SANTANA': 3632.77, 'NATAL': 3680.80, 'MACEIO': 3717.33,
  'RECIFE': 3723.97, 'BRASILIA': 3893.64, 'JOAO PESSOA': 3980.51, 'CAMPINA GRANDE': 4021.99,
  'PRAIA GRANDE': 4050.60, 'TERESINA': 4261.35, 'FORTALEZA': 4321.34, 'SALVADOR': 4655.16,
};
module.exports = Object.fromEntries(Object.entries(VALORES).map(([unidade, valor]) => [unidade, { valor, inicio, fim }]));
