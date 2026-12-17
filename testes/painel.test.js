// node --test testes/   (ou npm test). Nada aqui fala com a Meta nem com a planilha de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, { DASH_USER: '', DASH_PASSWORD: 'senha-de-teste', AUTH_SECRET: 'segredo-apenas-para-teste' });
const { instalar, estado } = require('./simulacao');
const { calcular, classificar, comFolga } = require('../lib/controle');
const { ehData, hojeBrasil, diasAntes, somarDias } = require('../lib/datas');
const { criarCookie, sessaoValida } = require('../lib/sessao');

const PATOS = 'act_3329256797366677';
const hoje = hojeBrasil();
const linha = (campanha, gasto, leads, id = campanha) => ({ id, campanha, conjunto: 'Conj', anuncio: 'Anúncio ' + id, gasto, leads });
const dados = { [PATOS]: {
  [hoje]: [linha('[MENSAGENS] A', 50, 5), linha('[GV]', 30, 1), linha('RECONHECIMENTO', 20, 0)],
  [diasAntes(hoje, 1)]: [linha('[MENSAGENS] A', 100, 4)],
} };

let servidor, base, cookie;
test.before(async () => {
  instalar(dados);
  servidor = await require('../ferramentas/servidor-local').iniciar(0);
  base = `http://localhost:${servidor.address().port}`;
  cookie = (await criarCookie()).split(';')[0];
});
test.after(() => servidor.close());
const pedir = (caminho, opcoes = {}) => fetch(base + caminho, { redirect: 'manual', ...opcoes, headers: { cookie, ...opcoes.headers } });
const enviar = (caminho, corpo, headers) => pedir(caminho, { method: 'POST', body: JSON.stringify(corpo), headers });

test('datas: recusa as que não existem', () => {
  assert.equal(ehData('2026-02-31'), false);
  assert.equal(ehData('2026-13-01'), false);
  assert.equal(ehData('2026-12-10'), true);
});

test('controle: pace na hora cheia pelo orçamento diário das campanhas de mensagens', () => {
  // 12h37, teto de 240 (10 por hora): vale até as 12h, esperado 120.
  const agora = Date.parse('2026-12-10T12:37:00-03:00');
  const orc = { valor: 3000, inicio: '2026-12-01', fim: '2026-12-15' };
  const horas = g => Array.from({ length: 24 }, (_, h) => (h < 12 ? g : 999));   // depois das 12h não conta
  const r = calcular(orc, 1050, { teto: 240, gastoHoje: 130, porHora: horas(10) }, agora);
  assert.deepEqual([r.horaCheia, r.gastoHoraCheia, r.esperadoHoraCheia, r.pace, r.status], [12, 120, 120, 1, 'verde']);
  assert.equal(calcular(orc, 1050, { teto: 240, gastoHoje: 0, porHora: horas(12) }, agora).status, 'vermelho');
  assert.equal(calcular(orc, 1050, { teto: 240, gastoHoje: 0, porHora: horas(8) }, agora).status, 'azul');
  // O período só dá o saldo: gasto da conta, dias restantes e quanto dá por dia.
  assert.deepEqual([r.saldo, r.diasRestantes, r.tetoDia], [1950, 6, 325]);
});

test('controle: folga de 3 pontos para trocar de faixa', () => {
  assert.equal(comFolga('vermelho', 1.13), 'vermelho');   // caiu um pouco: continua
  assert.equal(comFolga('vermelho', 1.11), 'laranja');    // caiu mais de 3 pontos do limite
  assert.equal(comFolga('verde', 1.07), 'verde');         // passou de 105% sem folga: continua
  assert.equal(comFolga('verde', 1.09), 'laranja');
  assert.equal(comFolga('verde', 1.20), 'vermelho');      // salto grande vai direto
  assert.equal(comFolga('azul', 0.97), 'azul');
  assert.equal(comFolga(null, 1.07), 'laranja');          // sem anterior: faixa normal
});

test('controle: sem orçamento diário ou antes da 1h não há status', () => {
  const orc = { valor: 100, inicio: '2026-12-01', fim: '2026-12-15' };
  const meioDia = Date.parse('2026-12-10T12:00:00-03:00');
  assert.equal(calcular(orc, 0, { teto: 0, gastoHoje: 0, porHora: [] }, meioDia).status, null);
  const cedo = calcular(orc, 0, { teto: 200, gastoHoje: 5, porHora: [5] }, Date.parse('2026-12-10T00:40:00-03:00'));
  assert.deepEqual([cedo.status, cedo.aguardando], [null, true]);
  const fim = calcular({ valor: 100, inicio: '2026-12-01', fim: '2026-12-05' }, 98, { teto: 240, gastoHoje: 0, porHora: Array(24).fill(10) }, meioDia);
  assert.deepEqual([fim.situacao, fim.tetoDia, fim.status], ['encerrado', null, 'verde']);
});

test('controle: limites das cores', () => {
  assert.deepEqual([1.16, 1.15, 1.05, 0.95, 0.94].map(classificar), ['vermelho', 'laranja', 'verde', 'verde', 'azul']);
});

test('sessão: vence em 24 h, e assinatura ou senha trocada não passam', async () => {
  const agora = Date.now();
  assert.equal(await sessaoValida(cookie, agora + 23.9 * 36e5), true);
  assert.equal(await sessaoValida(cookie, agora + 24.1 * 36e5), false);
  assert.equal(await sessaoValida(cookie.replace(/.$/, c => (c === '0' ? '1' : '0'))), false);
  assert.equal(await sessaoValida(cookie.replace(/=\d/, '=9')), false);
  process.env.DASH_PASSWORD = 'outra';
  assert.equal(await sessaoValida(cookie), false);
  process.env.DASH_PASSWORD = 'senha-de-teste';
});

test('acesso: sem login só abrem a entrada e os links rastreados', async () => {
  const sem = { headers: { cookie: '' } };
  for (const c of ['/', '/index.html', '/painel.js', '/lib/contas.js', '/README.md', '//patos', '/patos/../painel.js']) {
    const r = await pedir(c, sem);
    assert.equal(r.status, 302, c);
    assert.equal(r.headers.get('location'), '/login.html');
  }
  for (const c of ['/api/leads', '/api/orcamentos', '/api/estrategia', '/api/historico?mes=2026-12', '/api/acessos?link=patos']) assert.equal((await pedir(c, sem)).status, 401, c);
  assert.equal((await enviar('/api/orcamentos', {}, { cookie: '' })).status, 401);
  for (const c of ['/login.html', '/estilo.css', '/patos/', '/natal/', '/rastreio.js', '/api/entrar']) assert.equal((await pedir(c, sem)).status, 200, c);
  const visita = await enviar('/api/acessos', { link: 'natal' }, { cookie: '', 'user-agent': 'Mozilla/5.0 (iPhone)' });
  assert.equal(visita.status, 204);
});

test('login: senha errada, senha certa, renovação e saída', async () => {
  assert.equal((await enviar('/api/entrar', { senha: 'errada' }, { cookie: '' })).status, 401);
  const ok = await enviar('/api/entrar', { senha: 'senha-de-teste' }, { cookie: '' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.match((await pedir('/')).headers.get('set-cookie'), /^dash_sessao=\d{13}\..*Max-Age=86400/);
  assert.match((await enviar('/api/sair', {})).headers.get('set-cookie'), /^dash_sessao=; .*Max-Age=0/);
});

test('leads: CPL usa só mensagens e o gasto total soma tudo', async () => {
  const { unidades } = await (await pedir('/api/leads')).json();
  const u = unidades.find(x => x.unidade === 'PATOS');
  assert.deepEqual([u.leads, u.leadsMensagens, u.gastoMensagens, u.gastoTotal, u.campanhasAtivas], [6, 5, 50, 100, 3]);
  assert.deepEqual(u.anuncios[0], { id: '[MENSAGENS] A', nome: 'Anúncio [MENSAGENS] A', campanha: '[MENSAGENS] A', leads: 5 });
  assert.equal((await pedir('/api/leads?de=2026-12-01&ate=2026-12-02')).status, 400);
});

test('leads: falha numa conta não derruba as outras', async () => {
  estado.falhar.add(PATOS);
  const { unidades } = await (await pedir('/api/leads')).json();
  estado.falhar.clear();
  assert.equal(unidades.find(x => x.unidade === 'PATOS').erro, 'Falha simulada');
  assert.equal(unidades.filter(x => x.erro).length, 1);
});

test('histórico: cada dia encerrado do mês, sem hoje e sem outro mês', async () => {
  const d1 = diasAntes(hoje, 1);
  estado.chamadas.length = 0;
  const { unidades } = await (await pedir(`/api/historico?mes=${d1.slice(0, 7)}&ate=${d1}`)).json();
  const { dias, erro } = unidades.find(u => u.unidade === 'PATOS');
  assert.equal(erro, null);
  assert.deepEqual(dias, { [d1]: { leads: 4, leadsMensagens: 4, gastoMensagens: 100, gastoTotal: 100, conversas: 4, m3: 0, bloqueios: 0 } });
  assert.ok(estado.chamadas.every(c => !decodeURIComponent(c.relative_url).includes(`"until":"${hoje}"`)));
  for (const mes of ['2026-13', 'x', '2020-01', '2099-01']) assert.equal((await pedir('/api/historico?mes=' + mes)).status, 400, mes);
});

test('controle orçamento: alcance e orçamento diário, ao vivo e em dia encerrado', async () => {
  for (const q of ['', `?data=${diasAntes(hoje, 1)}`]) {
    const { unidades, anuncios } = await (await pedir('/api/estrategia' + q)).json();
    const u = unidades.find(x => x.unidade === 'PATOS');
    assert.equal(u.erro, null);
    assert.ok(u.orcamento > 0 && u.consumido === 100 && u.alcanceHoje > 0 && u.alcance7d > 0);
    assert.equal(anuncios, undefined);
  }
});

test('orçamentos: iniciais, salvar, remover e validar', async () => {
  const ler = async () => (await (await pedir('/api/orcamentos?t=1')).json());
  const de = async unidade => (await ler()).unidades.find(u => u.unidade === unidade);
  assert.equal((await de('PATOS')).orcamento.valor, 2912.68);
  assert.equal((await de('MOSSORO')).orcamento, null);

  const inicio = diasAntes(hoje, 1), fim = somarDias(hoje, 3);
  const r = await enviar('/api/orcamentos', { orcamentos: [{ unidade: 'PATOS', valor: 1000, inicio, fim }, { unidade: 'F. SANTANA', valor: null }] });
  assert.equal(r.status, 200);
  const patos = await de('PATOS');
  assert.deepEqual([patos.gasto, patos.saldo, patos.diasRestantes, patos.tetoDia, patos.teto, patos.gastoHoje], [200, 800, 4, 200, 120, 50]);   // saldo pela conta toda; teto e gasto de hoje só [MENSAGENS]
  assert.equal((await de('F. SANTANA')).orcamento, null);
  assert.equal((await de('NATAL')).orcamento.valor, 3680.8);   // quem não mudou continua igual

  for (const ruim of [{ unidade: 'X', valor: 1 }, { unidade: 'PATOS', valor: -1, inicio, fim }, { unidade: 'PATOS', valor: 10, inicio: fim, fim: inicio }, { unidade: 'PATOS', valor: 10 }]) {
    assert.equal((await enviar('/api/orcamentos', { orcamentos: [ruim] })).status, 400);
  }
  // Os orçamentos não aparecem entre as pessoas redirecionadas.
  assert.equal((await (await pedir('/api/acessos?link=patos')).json()).total, 0);
});

test('Meta: só consultas de leitura', () => {
  assert.ok(estado.chamadas.length > 0);
  assert.ok(estado.chamadas.every(c => c.method === 'GET'));
});
