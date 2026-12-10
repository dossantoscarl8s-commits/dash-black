// node --test testes/   (ou npm test). Nada aqui fala com a Meta nem com a planilha de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, { DASH_USER: '', DASH_PASSWORD: 'senha-de-teste', AUTH_SECRET: 'segredo-apenas-para-teste' });
const { instalar, estado } = require('./simulacao');
const { calcular, classificar } = require('../lib/controle');
const { ehData, hojeBrasil, diasAntes, somarDias } = require('../lib/datas');
const { criarCookie, sessaoValida } = require('../lib/sessao');

const PATOS = 'act_420039537079218';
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

test('controle: saldo, teto por dia, projeção e período decorrido', () => {
  // 10/12 ao meio-dia, orçamento de 01 a 15: restam 6 dias contando hoje.
  const agora = Date.parse('2026-12-10T12:00:00-03:00');
  const porDia = { '2026-11-30': 999, '2026-12-01': 400, '2026-12-07': 100, '2026-12-08': 200, '2026-12-09': 300, '2026-12-10': 50 };
  const r = calcular({ valor: 3000, inicio: '2026-12-01', fim: '2026-12-15' }, porDia, agora);
  assert.equal(r.gasto, 1050);              // o dia 30/11 fica fora
  assert.equal(r.saldo, 1950);
  assert.equal(r.diasRestantes, 6);
  assert.equal(r.tetoDia, 325);
  assert.equal(r.media, 200);
  assert.equal(r.projecao, 1000 + 200 * 6); // até ontem + média nos 6 dias
  assert.equal(r.decorrido, 9.5 / 15);
  assert.equal(r.status, 'azul');
});

test('controle: hoje acima da média entra inteiro na projeção e saldo negativo zera o teto', () => {
  const agora = Date.parse('2026-12-15T20:00:00-03:00');
  const r = calcular({ valor: 100, inicio: '2026-12-15', fim: '2026-12-15' }, { '2026-12-15': 180 }, agora);
  assert.deepEqual([r.projecao, r.saldo, r.tetoDia, r.status], [180, -80, 0, 'vermelho']);
});

test('controle: período encerrado e período futuro', () => {
  const agora = Date.parse('2026-12-10T12:00:00-03:00');
  const fim = calcular({ valor: 100, inicio: '2026-12-01', fim: '2026-12-05' }, { '2026-12-02': 98, '2026-12-09': 500 }, agora);
  assert.deepEqual([fim.situacao, fim.gasto, fim.projecao, fim.tetoDia, fim.decorrido, fim.status], ['encerrado', 98, 98, null, 1, 'verde']);
  const futuro = calcular({ valor: 100, inicio: '2026-12-16', fim: '2026-12-31' }, { '2026-12-09': 30 }, agora);
  assert.deepEqual([futuro.situacao, futuro.gasto, futuro.decorrido], ['futuro', 0, 0]);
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
  assert.deepEqual([patos.gasto, patos.saldo, patos.diasRestantes, patos.tetoDia], [200, 800, 4, 200]);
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
