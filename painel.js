// Painel de leads e orçamento. Atualiza a cada 30 s, só com a aba do navegador visível.

const INTERVALO = 30000;
const INTERVALO_CONTROLE = 120000;
const JANELA_MANUAL = 15000;   // cliques próximos no Atualizar dividem a mesma consulta
const INICIO_HISTORICO = '2026-11-03';
const PARAMS = new URLSearchParams(location.search);
const DEMO = PARAMS.has('demo');

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icone = nome => `<svg class="ic" aria-hidden="true"><use href="#i-${nome}"/></svg>`;

// ---- datas, sempre no horário de Brasília, como o servidor ----
const FUSO = {timeZone:'America/Sao_Paulo'};
const diaDe = t => new Date(t - 3*36e5).toISOString().slice(0,10);
const hojeBR = () => diaDe(Date.now());
const somarDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n*864e5).toISOString().slice(0,10);
const contarDias = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / 864e5) + 1;
const dataCurta = iso => `${iso.slice(8)}/${iso.slice(5,7)}`;
const faixa = (de, ate) => de === ate ? dataCurta(de) : `${dataCurta(de)} a ${dataCurta(ate)}`;
const hora = t => new Date(t).toLocaleTimeString('pt-BR', FUSO);
const dataHora = t => `${dataCurta(diaDe(+new Date(t)))} ${hora(t)}`;

// ---- números ----
const dinheiro = (v, casas) => v.toLocaleString('pt-BR', {style:'currency', currency:'BRL', minimumFractionDigits:casas, maximumFractionDigits:casas});
const brl = v => v == null ? '–' : dinheiro(v, Math.abs(v) >= 1000 ? 0 : 2);
const brlCheio = v => v == null ? '–' : dinheiro(v, 0);
const brlExato = v => v == null ? '–' : dinheiro(v, 2);
const inteiro = v => v == null ? '–' : v.toLocaleString('pt-BR');
const decimal = v => v == null ? '–' : v.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});
const pct = (v, casas = 1) => v == null ? '–' : v.toLocaleString('pt-BR', {style:'percent', maximumFractionDigits:casas});
const razao = (a, b) => b ? a/b : null;
const plural = (n, um, varios) => `${inteiro(n)} ${n === 1 ? um : varios}`;
const somar = (lista, campo) => lista.reduce((s, x) => s + (x[campo] || 0), 0);

// ---- guardado neste navegador ----
const CHAVE_LOGS = 'dash-leads-logs', CHAVE_EVENTOS = 'dash-leads-eventos', CHAVE_BASE = 'dash-leads-base';
const MAX_LOGS = 300, MAX_EVENTOS = 2000;
function lerGuardado(chave, padrao){ try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch(_) { return padrao; } }
function guardar(chave, valor){ if (DEMO) return; try { localStorage.setItem(chave, JSON.stringify(valor)); } catch(_) {} }

// ---- chamadas ao servidor ----
async function api(caminho, params = {}, corpo){
  if (DEMO) return demoRespostas[caminho](params, corpo);
  const q = new URLSearchParams(params).toString();
  const r = await fetch(`/api/${caminho}${q ? '?' + q : ''}`, corpo
    ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(corpo)}
    : {cache:'no-store'});
  if (r.status === 401) { location.replace('/login.html' + location.hash); return new Promise(() => {}); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.erro || 'Erro ' + r.status);
  return j;
}
// A CDN guarda a resposta por alguns segundos; a atualização manual fura esse cache.
const semCache = manual => manual ? {t:Math.floor(Date.now()/JANELA_MANUAL)} : {};

// ---- estado ----
let leadsHoje = null;           // resposta de /api/leads
let erroHoje = null;
// 'AAAA-MM' → {em, unidades, erro, busca}, com o resultado de cada dia encerrado do mês
const historico = new Map();
let orcamentos = null;          // resposta de /api/orcamentos
let erroOrcamentos = null;
let ultimoOk = null;
let falhou = false;

// ---- período ----
const ATALHOS = [
  {k:'hoje', t:'Hoje', faixa:h => [h, h]},
  {k:'ontem', t:'Ontem', faixa:h => [somarDias(h,-1), somarDias(h,-1)]},
  {k:'7dias', t:'7 dias', faixa:h => [somarDias(h,-6), h]},
  {k:'mes', t:'Este mês', faixa:h => [h.slice(0,8) + '01', h]},
];
const ehData = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));
function periodoDaUrl(){
  const k = PARAMS.get('periodo');
  if (ATALHOS.some(a => a.k === k)) return {k};
  const de = PARAMS.get('de') || PARAMS.get('dia'), ate = PARAMS.get('ate') || de;   // ?dia= é o link antigo
  return ehData(de) && ehData(ate) && de <= ate && ate <= hojeBR() ? {k:'outro', de, ate} : {k:'hoje'};
}
let periodo = periodoDaUrl();
// Os atalhos são recalculados a cada uso, então continuam certos depois da meia-noite.
function datas(){
  const atalho = ATALHOS.find(a => a.k === periodo.k);
  const [de, ate] = atalho ? atalho.faixa(hojeBR()) : [periodo.de, periodo.ate];
  return {de, ate};
}
const vendoHoje = () => { const {de} = datas(); return de === hojeBR(); };   // o período nunca passa de hoje
// "hoje", "no dia" ou "no período", conforme o que está na tela.
function quando(){ const {de, ate} = datas(); return de === hojeBR() ? 'hoje' : de === ate ? 'no dia' : 'no período'; }

// Soma os dias do período na própria tela: dias encerrados do histórico e hoje da leitura ao vivo.
// Devolve {d}, {erro} ou {} enquanto carrega.
const CAMPOS_SOMA = ['leads','leadsMensagens','gastoMensagens','gastoTotal','conversas','m3','bloqueios'];
const ontem = () => somarDias(hojeBR(), -1);
function mesesDe(de, ate){
  const fim = ate < ontem() ? ate : ontem(), meses = [];
  for (let m = de.slice(0,7); de <= fim && m <= fim.slice(0,7); m = somarDias(m + '-01', 31).slice(0,7)) meses.push(m);
  return meses;
}
function resultado(de, ate){
  const hoje = hojeBR();
  if (ate === hoje && !leadsHoje) return erroHoje ? {erro:erroHoje} : {};
  if (de === hoje) return {d:leadsHoje};
  const meses = mesesDe(de, ate).map(m => historico.get(m));
  const semDados = meses.find(m => !m?.unidades);
  if (semDados?.erro) return {erro:semDados.erro};
  if (meses.some(m => !m?.unidades)) return {};
  const aoVivo = ate === hoje ? new Map(leadsHoje.unidades.map(u => [u.unidade, u])) : null;
  return {d:{unidades:meses[0].unidades.map(({unidade}) => {
    const partes = meses.map(m => m.unidades.find(u => u.unidade === unidade)), hojeU = aoVivo?.get(unidade);
    const erro = partes.find(p => p?.erro)?.erro || hojeU?.erro || null;
    const soma = {unidade, erro, ...Object.fromEntries(CAMPOS_SOMA.map(c => [c, erro ? null : hojeU?.[c] || 0]))};
    if (!erro) for (const p of partes) for (const [dia, v] of Object.entries(p.dias)) {
      if (dia >= de && dia <= ate) for (const c of CAMPOS_SOMA) soma[c] += v[c] || 0;
    }
    return soma;
  })}};
}
const doPeriodo = () => { const {de, ate} = datas(); return resultado(de, ate); };

// Busca os meses que faltam ou passaram de 1 h, mantendo na tela o que já havia.
const VALIDADE_HISTORICO = 36e5;
const REPETIR_COM_ERRO = 60000;
function carregarHistorico(meses){
  return Promise.all(meses.map(mes => {
    const atual = historico.get(mes) || {};
    if (atual.busca) return atual.busca;
    const ruim = atual.erro || atual.unidades?.some(u => u.erro);
    if (atual.em && Date.now() - atual.em < (ruim ? REPETIR_COM_ERRO : VALIDADE_HISTORICO)) return null;
    const dia = hojeBR();
    const busca = api('historico', {mes, ate:ontem()})
      .then(d => ({em:Date.now(), unidades:d.unidades}), e => {
        registrar('erro', `Falha no histórico de ${mes.slice(5)}/${mes.slice(0,4)}: ${e.message}`);
        return {em:Date.now(), unidades:atual.unidades, erro:e.message};
      })
      .then(novo => {
        if (dia !== hojeBR()) { historico.delete(mes); return; }   // virou o dia no meio da busca
        historico.set(mes, novo);
        if (!vendoHoje()) renderPainel();
        renderLeadsControle();
      });
    historico.set(mes, {...atual, busca});
    return busca;
  }));
}
// O que os atalhos usam fica pronto antes do clique.
const mesesComuns = () => [...new Set([...mesesDe(hojeBR().slice(0,8) + '01', hojeBR()), ...mesesDe(somarDias(hojeBR(), -13), hojeBR())])];

function trocarPeriodo(novo){
  periodo = novo;
  const q = new URLSearchParams();
  if (DEMO) q.set('demo', '');
  if (novo.k === 'outro') { q.set('de', novo.de); q.set('ate', novo.ate); }
  else if (novo.k !== 'hoje') q.set('periodo', novo.k);
  history.replaceState(null, '', location.pathname + (q.size ? '?' + q : '') + location.hash);
  mostrando = POR_VEZ;
  fecharCalendario();
  renderTudo();
  const {de, ate} = datas();
  carregarHistorico(mesesDe(de, ate));
  carregarControle();
}

function renderAtalhos(){
  const {de, ate} = datas();
  $('atalhos').innerHTML = ATALHOS.map(a => `<button data-k="${a.k}" class="${a.k===periodo.k?'on':''}" aria-pressed="${a.k===periodo.k}" title="${faixa(...a.faixa(hojeBR()))}">${a.t}</button>`).join('')
    + `<button data-k="outro" class="${periodo.k==='outro'?'on':''}" aria-haspopup="dialog" aria-expanded="${!$('calendario').hidden}">${icone('calendario')}${periodo.k==='outro' ? faixa(de, ate) : 'Personalizado'}</button>`;
}
$('atalhos').onclick = e => {
  const k = e.target.closest('button')?.dataset.k;
  if (!k) return;
  if (k !== 'outro') trocarPeriodo({k});
  else if ($('calendario').hidden) abrirCalendario(); else fecharCalendario();
};

let calMes = null, calInicio = null;   // mês à mostra e primeira data já escolhida
function abrirCalendario(){
  calMes = datas().ate.slice(0,7);
  calInicio = null;
  $('calendario').hidden = false;
  renderCalendario();
  renderAtalhos();
}
function fecharCalendario(){ $('calendario').hidden = true; renderAtalhos(); }
function mudarMes(n){
  const [a, m] = calMes.split('-').map(Number);
  calMes = new Date(Date.UTC(a, m-1+n, 1)).toISOString().slice(0,7);
  renderCalendario();
}
function renderCalendario(){
  const [a, m] = calMes.split('-').map(Number), hoje = hojeBR();
  const vazios = new Date(Date.UTC(a, m-1, 1)).getUTCDay(), total = new Date(Date.UTC(a, m, 0)).getUTCDate();
  const marcado = calInicio ? {de:calInicio, ate:calInicio} : datas();
  const dias = Array.from({length:total}, (_, i) => `${calMes}-${String(i+1).padStart(2,'0')}`).map(d => {
    const classe = d === marcado.de || d === marcado.ate ? 'ponta' : d > marcado.de && d < marcado.ate ? 'entre' : '';
    return `<button data-d="${d}" class="${classe}" ${d < INICIO_HISTORICO || d > hoje ? 'disabled' : ''}>${+d.slice(8)}</button>`;
  });
  $('calendario').innerHTML = `
    <div class="cal-topo"><button class="so-icone" data-mes="-1" aria-label="Mês anterior" ${calMes <= INICIO_HISTORICO.slice(0,7)?'disabled':''}>‹</button>
      <span>${new Date(Date.UTC(a, m-1, 15)).toLocaleDateString('pt-BR', {month:'long', year:'numeric', timeZone:'UTC'})}</span>
      <button class="so-icone" data-mes="1" aria-label="Próximo mês" ${calMes >= hoje.slice(0,7)?'disabled':''}>›</button></div>
    <div class="cal-dias">${['D','S','T','Q','Q','S','S'].map(d => `<small>${d}</small>`).join('')}${'<span></span>'.repeat(vazios)}${dias.join('')}</div>
    <p class="info">${calInicio ? `Início em ${dataCurta(calInicio)}. Agora escolha o fim.` : 'Escolha a data de início.'}</p>`;
}
$('calendario').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mes) { mudarMes(Number(b.dataset.mes)); return; }
  const d = b.dataset.d;
  if (!calInicio) { calInicio = d; renderCalendario(); return; }
  const [de, ate] = [calInicio, d].sort();
  trocarPeriodo({k:'outro', de, ate});
};
// O clique redesenha o calendário, então vale o caminho do evento e não o alvo, que já saiu da página.
document.addEventListener('click', e => { if (!$('calendario').hidden && !e.composedPath().includes($('periodo'))) fecharCalendario(); });

// ---- abas ----
const ABAS = ['painel','chegadas','controle','logs'];
let abaAtual = 'painel';
function abrirAba(nome){
  if (nome === 'estrategia') nome = 'controle';   // link antigo
  abaAtual = ABAS.includes(nome) ? nome : 'painel';
  ABAS.forEach(a => { $('aba-'+a).hidden = a !== abaAtual; });
  $('periodo').hidden = abaAtual === 'logs';
  document.querySelectorAll('#tabs button').forEach(b => {
    b.classList.toggle('on', b.dataset.aba === abaAtual);
    b.setAttribute('aria-selected', b.dataset.aba === abaAtual);
  });
}
$('tabs').onclick = e => { const b = e.target.closest('button'); if (b) location.hash = b.dataset.aba; };
addEventListener('hashchange', () => { esconderDica(); abrirAba(location.hash.slice(1)); carregarControle(); });

// ---- logs ----
let filtroLog = 'todos';
const ROTULOS = {ok:'Atualização', manual:'Manual', lead:'Lead', erro:'Erro', info:'Info'};
let logs = lerGuardado(CHAVE_LOGS, []);
// Atualizações seguidas e erros repetidos viram uma linha só, com contador.
function registrar(tipo, texto){
  const topo = logs[0];
  if (topo && topo.tipo === tipo && (tipo === 'ok' || topo.texto === texto)) {
    topo.t = Date.now(); topo.texto = texto; topo.vezes = (topo.vezes || 1) + 1;
  } else {
    logs.unshift({tipo, texto, t:Date.now()});
  }
  logs = logs.slice(0, MAX_LOGS);
  guardar(CHAVE_LOGS, logs);
  renderLogs();
}
function renderLogs(){
  const passa = l => filtroLog === 'todos' || l.tipo === filtroLog || (filtroLog === 'ok' && l.tipo === 'manual');
  const linhas = logs.filter(passa);
  $('logLinhas').innerHTML = linhas.length
    ? linhas.map(l => `<tr><td class="esq">${dataHora(l.t)}</td><td class="esq"><span class="tag ${l.tipo}">${ROTULOS[l.tipo]}</span></td><td class="msg">${esc(l.texto)}${l.vezes>1?` <span class="info">(${l.vezes}x)</span>`:''}</td></tr>`).join('')
    : '<tr><td class="msg" colspan="3"><div class="empty">Nenhum registro.</div></td></tr>';
  document.querySelectorAll('#filtros button').forEach(b => b.classList.toggle('on', b.dataset.f === filtroLog));
}
$('filtros').onclick = e => { const b = e.target.closest('button'); if (b) { filtroLog = b.dataset.f; renderLogs(); } };
$('limpar').onclick = () => { logs = []; guardar(CHAVE_LOGS, logs); renderLogs(); };

// ---- chegadas de leads ----
// A Meta não avisa cada lead: a chegada é percebida quando o contador sobe entre duas leituras, e a
// origem é o anúncio cujo contador subiu. O histórico fica guardado neste navegador.
let eventos = DEMO ? [] : lerGuardado(CHAVE_EVENTOS, []);
let base = null;               // última leitura: {dia, leads:{unidade:n}, ads:{id:n}}
let novos = {};                // {unidade: n} da última leitura, para o destaque nos cards
let filtroUnidade = '';
const POR_VEZ = 60;
let mostrando = POR_VEZ;

function origens(u, quantos){
  const lista = [];
  for (const a of u.anuncios) {
    for (let n = a.leads - (base.ads[a.id] || 0); n > 0 && lista.length < quantos; n--) lista.push({anuncio:a.nome, campanha:a.campanha});
  }
  while (lista.length < quantos) lista.push({});
  return lista;
}

function processarChegadas(d){
  // Abas abertas ao mesmo tempo dividem o histórico: cada leitura parte do que está guardado,
  // para uma aba não apagar as chegadas da outra nem contar o mesmo lead duas vezes.
  if (!DEMO) { eventos = lerGuardado(CHAVE_EVENTOS, eventos); base = lerGuardado(CHAVE_BASE, base); }
  const hoje = hojeBR(), ok = d.unidades.filter(u => u.leads != null);
  novos = {};
  if (base?.dia === hoje) for (const u of ok) {
    const n = u.leads - (base.leads[u.unidade] ?? u.leads);
    if (n <= 0) continue;
    novos[u.unidade] = n;
    const t = Date.now();
    for (const o of origens(u, n)) {
      eventos.unshift({unidade:u.unidade, n:1, t, ...o});
      registrar('lead', `${u.unidade} · ${o.anuncio ? `${o.anuncio} · ${o.campanha}` : 'anúncio não identificado'}`);
    }
  }
  if (Object.keys(novos).length) {
    eventos = eventos.slice(0, MAX_EVENTOS);
    guardar(CHAVE_EVENTOS, eventos);
  }
  // Unidade que falhou nesta leitura mantém o último número conhecido do dia.
  const antes = base?.dia === hoje ? base : {leads:{}, ads:{}};
  base = {dia:hoje,
    leads:{...antes.leads, ...Object.fromEntries(ok.map(u => [u.unidade, u.leads]))},
    ads:{...antes.ads, ...Object.fromEntries(ok.flatMap(u => u.anuncios.map(a => [a.id, a.leads])))}};
  guardar(CHAVE_BASE, base);
}

function renderChegadas(){
  const {de, ate} = datas();
  const noPeriodo = eventos.filter(e => { const d = diaDe(e.t); return d >= de && d <= ate; });
  const unidades = [...new Set(noPeriodo.map(e => e.unidade))].sort();
  if (filtroUnidade && !unidades.includes(filtroUnidade)) unidades.push(filtroUnidade);
  $('chegUnidade').innerHTML = ['', ...unidades].map(u => `<option value="${esc(u)}" ${u===filtroUnidade?'selected':''}>${esc(u || 'Todas')}</option>`).join('');
  const lista = noPeriodo.filter(e => !filtroUnidade || e.unidade === filtroUnidade);
  $('chegInfo').textContent = `${plural(somar(lista, 'n'), 'lead percebido', 'leads percebidos')} neste navegador · ${faixa(de, ate)}`;
  if (!lista.length) {
    $('chegLista').innerHTML = `<div class="vazio"><strong>Nenhuma chegada registrada neste período</strong><span>${vendoHoje() ? 'Os próximos leads aparecem aqui assim que a Meta contar.' : 'As chegadas só ficam registradas enquanto o painel está aberto.'}</span></div>`;
    return;
  }
  let html = '', dia = '';
  for (const e of lista.slice(0, mostrando)) {
    const d = diaDe(e.t);
    if (d !== dia) { html += `${dia ? '</ul>' : ''}<h2 class="dia-cheg">${d === hojeBR() ? 'Hoje' : dataCurta(d)}</h2><ul class="lista-cheg">`; dia = d; }
    // Chegadas antigas guardaram só o texto "Anúncio: nome".
    const anuncio = e.anuncio || (e.dica || '').replace(/Anúncio: /g, '').replace(/\n/g, ', ') || 'Anúncio não identificado';
    html += `<li><time>${hora(e.t).slice(0,5)}</time><strong>${esc(e.unidade)}${e.n > 1 ? ` +${e.n}` : ''}</strong><span>${esc(anuncio)}</span></li>`;
  }
  html += '</ul>';
  if (lista.length > mostrando) html += `<button class="mais" id="chegMais">Mostrar mais ${Math.min(POR_VEZ, lista.length - mostrando)}</button>`;
  $('chegLista').innerHTML = html;
}
$('chegUnidade').onchange = e => { filtroUnidade = e.target.value; mostrando = POR_VEZ; renderChegadas(); };

$('chegLista').onclick = e => { if (e.target.closest('#chegMais')) { mostrando += POR_VEZ; renderChegadas(); } };

// ---- balão de detalhes ----
function abrirDica(alvo, html){
  const dica = $('dica');
  dica.innerHTML = html;
  dica.hidden = false;
  const r = alvo.getBoundingClientRect(), w = dica.offsetWidth, h = dica.offsetHeight;
  dica.style.left = `${Math.max(12, Math.min(r.right - w, innerWidth - w - 12))}px`;
  dica.style.top = `${r.bottom + h + 12 > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
}
function esconderDica(){ $('dica').hidden = true; }
addEventListener('scroll', esconderDica, {passive:true});
addEventListener('keydown', e => { if (e.key === 'Escape') { esconderDica(); if (!$('calendario').hidden) fecharCalendario(); } });
addEventListener('storage', e => {
  if (e.key === CHAVE_EVENTOS && !DEMO) { eventos = lerGuardado(CHAVE_EVENTOS, eventos); renderChegadas(); }
});

// ---- tabelas ordenadas pelo título da coluna ----
function tabelaOrdenavel(idCab, idCorpo, colunas, inicial, vazio, celulas){
  let ordem = inicial, dados = [];
  $(idCab).innerHTML = `<tr>${colunas.map(c => `<th class="${c.txt?'esq':''}" data-k="${c.k}"><button class="ord" title="${c.dica || 'Ordenar'}"><span class="tit">${c.t}</span><span class="seta"></span></button></th>`).join('')}</tr>`;

  function comparar(a, b){
    const x = a[ordem.k], y = b[ordem.k];
    if (x == null || y == null) return (x == null) - (y == null);   // sem valor fica sempre no fim
    return ordem.dir * (typeof x === 'string' ? x.localeCompare(y, 'pt-BR') : x - y);
  }
  function desenhar(){
    document.querySelectorAll(`#${idCab} th[data-k]`).forEach(th => {
      const ativa = th.dataset.k === ordem.k;
      if (ativa) th.setAttribute('aria-sort', ordem.dir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort');
      th.querySelector('.seta').textContent = ativa ? (ordem.dir > 0 ? '▲' : '▼') : '';
    });
    $(idCorpo).innerHTML = dados.length
      ? [...dados].sort(comparar).map(l => `<tr>${celulas(l)}</tr>`).join('')
      : `<tr><td class="esq" colspan="${colunas.length}"><div class="empty">${vazio}</div></td></tr>`;
  }
  $(idCab).onclick = e => {
    const th = e.target.closest('.ord')?.closest('th');
    if (!th) return;
    const k = th.dataset.k;
    ordem = ordem.k === k ? {k, dir:-ordem.dir} : {k, dir:colunas.find(c => c.k === k).txt ? 1 : -1};
    desenhar();
  };
  return {
    mostrar(novosDados){ dados = novosDados; desenhar(); },
    titulo(k, texto){ document.querySelector(`#${idCab} th[data-k="${k}"] .tit`).textContent = texto; },
    carregando(){ $(idCorpo).innerHTML = Array(6).fill(`<tr><td colspan="${colunas.length}">${esqueleto('100%', 18)}</td></tr>`).join(''); },
  };
}

// ---- painel ----
const STATUS = {vermelho:'Vai estourar', laranja:'Acima do ritmo', verde:'No ritmo', azul:'Vai sobrar'};
const STATUS_FIM = {vermelho:'Estourou', laranja:'Passou do previsto', verde:'Dentro do previsto', azul:'Sobrou'};
const STATUS_CURTO = {vermelho:'Estoura', laranja:'Acima', verde:'No ritmo', azul:'Sobra'};   // nos cards, onde falta espaço
const rotuloStatus = o => o.situacao === 'futuro' ? 'Ainda não começou' : o.situacao === 'encerrado' ? STATUS_FIM[o.status] : STATUS[o.status];
const corStatus = o => `st-${o.situacao === 'futuro' ? 'neutro' : o.status}`;
const esqueleto = (largura, altura) => `<span class="esq-c" style="width:${largura};height:${altura}px"></span>`;
const barra = o => `<div class="barra"><i style="width:${Math.min(o.usado*100, 100).toFixed(1)}%"></i><b style="left:${(o.decorrido*100).toFixed(1)}%" title="Parte do período que já passou"></b></div>`;

function renderKpis(d){
  const kpi = (rotulo, valor, sub, classe = '', dica = '') => `<div class="kpi ${classe}" ${dica ? `title="${esc(dica)}"` : ''}><div class="l">${rotulo}</div><div class="v">${valor}</div><div class="s">${sub}</div></div>`;
  if (!d) {
    $('kpis').innerHTML = ['Leads','Gasto total','CPL','Qualificação','Campanhas ativas'].map((r, i) => kpi(r, esqueleto('70%', 30), esqueleto('90%', 12), i ? '' : 'main')).join('');
    return;
  }
  const ok = d.unidades.filter(u => u.leads != null);
  const conversas = somar(ok, 'conversas'), m3 = somar(ok, 'm3');
  const chegaram = vendoHoje() ? Object.values(novos).reduce((a, b) => a + b, 0) : 0;
  const ativas = (leadsHoje?.unidades || []).filter(u => u.campanhasAtivas != null);
  const {de, ate} = datas();
  $('kpis').innerHTML = [
    kpi(`Leads ${quando()}${vendoHoje() ? '' : ` · ${faixa(de, ate)}`}`, inteiro(somar(ok, 'leads')), chegaram ? `+${chegaram} na última atualização` : `${ok.length} de ${d.unidades.length} unidades`, 'main'),
    kpi('Gasto total', brl(somar(ok, 'gastoTotal')), `${brl(somar(ok, 'gastoMensagens'))} em mensagens`, '', 'Todas as campanhas das contas, inclusive Reconhecimento.'),
    kpi('CPL', brl(razao(somar(ok, 'gastoMensagens'), somar(ok, 'leadsMensagens'))), 'só campanhas de mensagens', '', 'Gasto das campanhas [MENSAGENS] ÷ leads dessas campanhas.'),
    kpi('Qualificação', pct(razao(m3, conversas)), `${inteiro(m3)} de ${inteiro(conversas)} conversas · ${plural(somar(ok, 'bloqueios'), 'bloqueio', 'bloqueios')}`, '', 'Conversas com 3 ou mais mensagens do cliente ÷ conversas iniciadas.'),
    kpi('Campanhas ativas', ativas.length ? inteiro(somar(ativas, 'campanhasAtivas')) : '–', 'agora, em todas as contas'),
  ].join('');
}

// ---- unidades: cards compactos ou tabela, das mais críticas para as mais folgadas ----
const CHAVE_VISAO = 'dash-visao';
let visao = lerGuardado(CHAVE_VISAO, 'cards') === 'tabela' ? 'tabela' : 'cards';
let filtroStatus = 'todas';
const GRUPOS = [['todas','Todas'], ['vermelho',STATUS.vermelho], ['laranja',STATUS.laranja], ['verde',STATUS.verde], ['azul',STATUS.azul], ['sem','Sem orçamento']];

const orcamentoDe = unidade => orcamentos?.unidades.find(x => x.unidade === unidade);
const calculado = o => Boolean(o?.orcamento && !o.erro);
const grupoDe = o => o && !o.orcamento ? 'sem' : calculado(o) && o.situacao !== 'futuro' ? o.status : 'outras';
const projecaoPct = o => calculado(o) && o.situacao !== 'futuro' ? o.projecao / o.orcamento.valor : null;

// Junta leads e orçamento numa linha por unidade, já em ordem de criticidade.
function linhasUnidades(d){
  // O histórico não tem campanhas ativas: são sempre as de agora.
  const ativas = new Map((leadsHoje?.unidades || []).map(u => [u.unidade, u.campanhasAtivas]));
  return d.unidades.map(u => {
    const o = orcamentoDe(u.unidade), c = calculado(o) ? o : null;
    return {...u, o, ativas:ativas.get(u.unidade), cpl:razao(u.gastoMensagens, u.leadsMensagens), projPct:projecaoPct(o),
      saldo:c?.saldo, tetoDia:c?.tetoDia, usado:c?.usado, gastoPeriodo:c?.gasto, valor:o?.orcamento?.valor, projecao:c?.projecao};
  }).sort((a, b) => (b.projPct ?? -1) - (a.projPct ?? -1) || (b.leads ?? -1) - (a.leads ?? -1));
}

function blocoFinanceiro({unidade, o}){
  const botao = texto => `<button class="definir" data-editar="${esc(unidade)}">${texto}</button>`;
  if (!o) return erroOrcamentos ? '<p class="fraco">Orçamento indisponível agora</p>' : esqueleto('100%', 44);
  if (!o.orcamento) return botao('Definir orçamento');
  if (o.erro) return `<p class="erro">Orçamento: ${esc(o.erro)}</p>`;
  return `${barra(o)}
    <div class="par"><span><small>Saldo</small> <strong class="${o.saldo < 0 ? 'neg' : ''}">${brlCheio(o.saldo)}</strong></span>${o.situacao === 'encerrado' ? '' : `<span><small title="Teto por dia até o fim do período">Teto</small> <strong>${brlCheio(o.tetoDia)}</strong></span>`}</div>
    ${o.situacao === 'encerrado' ? botao('Encerrado · definir novo') : `<div class="par fraco"><span>${brlCheio(o.gasto)} de ${brlCheio(o.orcamento.valor)}</span><span>${pct(o.usado, 0)}</span></div>`}`;
}

function card(u, destacar){
  const novo = destacar && novos[u.unidade], status = calculado(u.o);
  return `<article class="card ${status ? corStatus(u.o) : 'st-neutro'} ${novo ? 'flash' : ''}" data-det="${esc(u.unidade)}" tabindex="0">
    <div class="par"><h3>${esc(u.unidade)}</h3>${status ? `<span class="chip" title="${rotuloStatus(u.o)}">${u.o.situacao === 'corrente' ? STATUS_CURTO[u.o.status] : u.o.situacao === 'futuro' ? 'A começar' : 'Encerrado'}</span>` : ''}</div>
    ${u.leads == null ? `<p class="erro">Leads: ${esc(u.erro)}</p>` : `
    <div class="par"><span><b class="n">${inteiro(u.leads)}</b> <small>${u.leads === 1 ? 'lead' : 'leads'}</small>${novo ? `<em class="plus">+${novo}</em>` : ''}</span><span><small>CPL</small> <strong>${brl(u.cpl)}</strong></span></div>
    <div class="par fraco"><span>Gasto ${brl(u.gastoTotal)}</span><span>${u.ativas == null ? '–' : plural(u.ativas, 'ativa', 'ativas')}</span></div>`}
    ${blocoFinanceiro(u)}</article>`;
}

const tabPainel = tabelaOrdenavel('paiCab', 'paiLinhas', [
  {k:'unidade', t:'Unidade', txt:true},
  {k:'projPct', t:'Status', dica:'Projeção no fim do período sobre o orçamento'},
  {k:'saldo', t:'Saldo'},
  {k:'tetoDia', t:'Teto/dia', dica:'Saldo dividido pelos dias restantes, contando hoje'},
  {k:'usado', t:'% usado', dica:'A marca branca mostra quanto do período já passou'},
  {k:'gastoPeriodo', t:'Gasto no período'},
  {k:'valor', t:'Orçamento'},
  {k:'projecao', t:'Projeção'},
  {k:'leads', t:'Leads'},
  {k:'cpl', t:'CPL', dica:'Só campanhas de mensagens'},
  {k:'gastoTotal', t:'Gasto total', dica:'Todas as campanhas da conta, no período escolhido no topo'},
  {k:'ativas', t:'Ativas', dica:'Campanhas ativas agora'},
], {k:'projPct', dir:-1}, 'Nenhuma unidade com este status.', u => `
  <td class="esq"><button class="nome-uni" data-editar="${esc(u.unidade)}" title="Editar o orçamento">${esc(u.unidade)}</button></td>
  <td class="${calculado(u.o) ? corStatus(u.o) : 'st-neutro'}">${calculado(u.o) ? `<span class="chip">${rotuloStatus(u.o)}${u.projPct == null ? '' : ` ${pct(u.projPct, 0)}`}</span>` : u.o?.erro ? `<span title="${esc(u.o.erro)}">Erro</span>` : '–'}</td>
  <td class="forte ${u.saldo < 0 ? 'neg' : ''}">${brl(u.saldo)}</td><td>${brl(u.tetoDia)}</td>
  <td class="${calculado(u.o) ? corStatus(u.o) : ''}">${calculado(u.o) ? `<div class="usado">${barra(u.o)}<span>${pct(u.usado, 0)}</span></div>` : '–'}</td>
  <td>${brl(u.gastoPeriodo)}</td><td>${brl(u.valor)}</td><td>${brl(u.projecao)}</td>
  <td class="forte" title="${esc(u.erro || '')}">${inteiro(u.leads)}</td><td>${brl(u.cpl)}</td><td>${brl(u.gastoTotal)}</td><td>${inteiro(u.ativas)}</td>`);

function renderUnidades(d, destacar){
  esconderDica();
  $('visao').innerHTML = [['cards','Cards'], ['tabela','Tabela']].map(([k, t]) => `<button data-v="${k}" class="${k===visao?'on':''}" aria-pressed="${k===visao}">${t}</button>`).join('');
  $('paiTabela').hidden = visao !== 'tabela';
  $('grid').hidden = visao !== 'cards';
  $('mainGrid').classList.toggle('larga', visao === 'tabela');
  if (!d) {
    $('status-filtros').innerHTML = esqueleto('320px', 32);
    tabPainel.carregando();
    $('grid').innerHTML = Array(17).fill(`<div class="card st-neutro" aria-hidden="true">${esqueleto('60%', 16)}${esqueleto('100%', 22)}${esqueleto('100%', 50)}</div>`).join('');
    return;
  }
  tabPainel.titulo('leads', `Leads ${quando()}`);
  const linhas = linhasUnidades(d);
  const quantas = k => k === 'todas' ? linhas.length : linhas.filter(u => grupoDe(u.o) === k).length;
  $('status-filtros').innerHTML = GRUPOS.filter(([k]) => quantas(k) || k === filtroStatus)
    .map(([k, t]) => `<button data-s="${k}" class="st-${k in STATUS ? k : 'neutro'} ${k===filtroStatus?'on':''}" aria-pressed="${k===filtroStatus}">${k in STATUS ? `<span class="chip">${t}</span>` : t} <b>${quantas(k)}</b></button>`).join('');
  const visiveis = linhas.filter(u => filtroStatus === 'todas' || grupoDe(u.o) === filtroStatus);
  tabPainel.mostrar(visiveis);
  $('grid').innerHTML = visiveis.map(u => card(u, destacar)).join('') || '<div class="vazio">Nenhuma unidade com este status.</div>';
  if (destacar) setTimeout(() => document.querySelectorAll('.card.flash').forEach(c => c.classList.remove('flash')), 2500);
}
$('visao').onclick = e => { const b = e.target.closest('button'); if (b) { visao = b.dataset.v; guardar(CHAVE_VISAO, visao); renderPainel(); } };
$('status-filtros').onclick = e => { const b = e.target.closest('button'); if (b) { filtroStatus = b.dataset.s; renderPainel(); } };

// Detalhes do card: com o mouse parado em cima, no foco do teclado ou no toque.
const ESPERA_DETALHE = 350;
let esperaDetalhe = null;
function mostrarDetalhe(alvo){
  const {d} = doPeriodo(), u = d && linhasUnidades(d).find(x => x.unidade === alvo.dataset.det);
  if (!u) return;
  const l = (rotulo, v) => `<div><dt>${rotulo}</dt><dd>${v}</dd></div>`, o = u.o, {de, ate} = datas();
  const resultados = u.leads == null ? '' : l(`Leads ${quando()}`, inteiro(u.leads)) + l('Gasto total da conta', brlExato(u.gastoTotal)) + l('Gasto em mensagens', brlExato(u.gastoMensagens))
    + l('CPL (só mensagens)', brlExato(u.cpl)) + l('Conversas com 3+ msgs', `${inteiro(u.m3)} de ${inteiro(u.conversas)}`) + l('Campanhas ativas agora', inteiro(u.ativas));
  const doOrcamento = !calculado(o) ? '' : l('Orçamento', brlExato(o.orcamento.valor)) + l('Gasto no período', brlExato(o.gasto)) + l('Saldo', brlExato(o.saldo))
    + l('Usado / período decorrido', `${pct(o.usado, 0)} / ${pct(o.decorrido, 0)}`)
    + (o.situacao === 'encerrado' ? '' : l(`Teto por dia (${plural(o.diasRestantes, 'dia', 'dias')})`, brlExato(o.tetoDia)) + l('Média dos últimos 3 dias', brlExato(o.media)) + l(`Projeção em ${dataCurta(o.orcamento.fim)}`, `${brlExato(o.projecao)} (${pct(o.projecao/o.orcamento.valor, 0)})`));
  abrirDica(alvo, `<strong>${esc(u.unidade)}</strong>
    ${resultados && `<dl class="linhas"><dt class="rot">${vendoHoje() ? 'Hoje' : faixa(de, ate)}</dt>${resultados}</dl>`}
    ${doOrcamento && `<dl class="linhas"><dt class="rot">Orçamento de ${faixa(o.orcamento.inicio, o.orcamento.fim)}</dt>${doOrcamento}</dl>`}`);
}
const cardDe = e => e.target.closest('button') ? null : e.target.closest('[data-det]');
$('grid').addEventListener('mouseover', e => {
  const c = cardDe(e);
  if (!c || c.contains(e.relatedTarget)) return;
  clearTimeout(esperaDetalhe);
  esperaDetalhe = setTimeout(() => { if (c.isConnected) mostrarDetalhe(c); }, ESPERA_DETALHE);
});
$('grid').addEventListener('mouseout', e => {
  const c = e.target.closest('[data-det]');
  if (c && !c.contains(e.relatedTarget)) { clearTimeout(esperaDetalhe); esconderDica(); }
});
$('grid').addEventListener('click', e => { const c = cardDe(e); if (c) { clearTimeout(esperaDetalhe); mostrarDetalhe(c); } });
$('grid').addEventListener('focusin', e => { if (e.target.matches('[data-det]:focus-visible')) mostrarDetalhe(e.target); });
$('grid').addEventListener('focusout', esconderDica);

function renderOrcamento(){
  const topo = '<div class="orc-topo"><h2>Saldo do orçamento</h2></div>';
  if (!orcamentos) {
    $('orc').innerHTML = topo + (erroOrcamentos
      ? `<p class="info">Não foi possível calcular agora: ${esc(erroOrcamentos)}</p>`
      : esqueleto('60%', 28) + Array(8).fill(`<div class="orc-lin">${esqueleto('100%', 30)}</div>`).join(''));
    return;
  }
  // Quem corre mais risco de estourar vem primeiro; sem orçamento fica no fim.
  const com = orcamentos.unidades.filter(u => u.orcamento && !u.erro).sort((a, b) => b.projecao/b.orcamento.valor - a.projecao/a.orcamento.valor);
  const comErro = orcamentos.unidades.filter(u => u.orcamento && u.erro), sem = orcamentos.unidades.filter(u => !u.orcamento);
  const total = com.reduce((s, u) => s + u.orcamento.valor, 0);
  const linha = (u, classe, direita, baixo) => `<button class="orc-lin ${classe}" data-editar="${esc(u.unidade)}" title="Editar o orçamento${u.orcamento ? ` · ${faixa(u.orcamento.inicio, u.orcamento.fim)}` : ''}"><div class="a"><span class="chip">${esc(u.unidade)}</span><span>${direita}</span></div>${baixo}</button>`;
  $('orc').innerHTML = `${topo}
    ${orcamentos.aviso ? `<p class="orc-aviso">${esc(orcamentos.aviso)}</p>` : ''}
    ${com.length ? `<div class="orc-total">${brlExato(somar(com, 'saldo'))}</div><p class="info">de ${brlExato(total)} em ${plural(com.length, 'unidade', 'unidades')}</p>` : '<p class="info">Nenhuma unidade com orçamento definido.</p>'}
    <div class="orc-lista">${com.map(u => linha(u, corStatus(u), `<span class="${u.saldo < 0 ? 'neg' : ''}">${brl(u.saldo)}</span>`, barra(u))).join('')}
      ${comErro.map(u => linha(u, 'st-neutro', '–', `<div class="b"><span>${esc(u.erro)}</span></div>`)).join('')}
      ${sem.map(u => linha(u, 'st-neutro', 'Definir', '')).join('')}</div>`;
}

function renderPainel(destacar = false){
  const {d, erro} = doPeriodo();
  if (!d && erro) {
    $('kpis').innerHTML = $('status-filtros').innerHTML = '';
    $('grid').hidden = false;
    $('paiTabela').hidden = true;
    $('grid').innerHTML = `<div class="vazio"><strong>Não foi possível carregar este período</strong><span class="erro">${esc(erro)}</span><button id="tentar">Tentar de novo</button></div>`;
    $('tentar').onclick = () => {
      erroHoje = null;
      for (const [mes, h] of historico) if (h.erro) historico.delete(mes);
      renderPainel();
      ciclo(true);
    };
  } else {
    renderKpis(d);
    renderUnidades(d, destacar);
  }
  renderOrcamento();
}
function renderTudo(){ renderAtalhos(); renderPainel(); renderChegadas(); }

// ---- edição dos orçamentos ----
document.addEventListener('click', e => {
  const b = e.target.closest('[data-editar]');
  if (b && orcamentos) abrirEditor(b.dataset.editar);
});
// Aceita 2912,68 · 2.912,68 · 2912.68 · 2.912
function lerValor(texto){
  let t = texto.replace(/[R$\s]/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return /^\d+(\.\d+)?$/.test(t) ? Math.round(Number(t)*100)/100 : NaN;
}
function abrirEditor(unidade){
  const com = orcamentos.unidades.find(u => u.orcamento)?.orcamento;
  $('edDe').value = com?.inicio || hojeBR();
  $('edAte').value = com?.fim || '';
  $('edErro').textContent = '';
  $('edLinhas').innerHTML = orcamentos.unidades.map(({unidade:u, orcamento:o}) => `<div class="ed-lin" data-u="${esc(u)}"><strong>${esc(u)}</strong>
    <label>Orçamento (R$) <input name="valor" inputmode="decimal" autocomplete="off" placeholder="Sem orçamento" value="${o ? decimal(o.valor) : ''}"></label>
    <label>Início <input name="inicio" type="date" value="${o?.inicio || com?.inicio || ''}"></label>
    <label>Fim <input name="fim" type="date" value="${o?.fim || com?.fim || ''}"></label></div>`).join('');
  $('editor').showModal();
  const alvo = unidade && [...$('edLinhas').children].find(l => l.dataset.u === unidade);
  if (alvo) { alvo.scrollIntoView({block:'center'}); alvo.querySelector('input').select(); }
}
$('edAplicar').onclick = () => document.querySelectorAll('#edLinhas .ed-lin').forEach(l => {
  if ($('edDe').value) l.querySelector('[name=inicio]').value = $('edDe').value;
  if ($('edAte').value) l.querySelector('[name=fim]').value = $('edAte').value;
});
$('edCancelar').onclick = () => $('editor').close();
$('edForm').onsubmit = async e => {
  e.preventDefault();
  const mudancas = [];
  let ruim = null;
  for (const l of $('edLinhas').children) {
    const unidade = l.dataset.u, atual = orcamentos.unidades.find(u => u.unidade === unidade)?.orcamento;
    const [texto, inicio, fim] = ['valor','inicio','fim'].map(n => l.querySelector(`[name=${n}]`).value.trim());
    const valor = lerValor(texto);
    const erro = texto && (!(valor > 0) ? 'valor inválido' : !inicio || !fim ? 'informe início e fim' : fim < inicio ? 'o fim vem antes do início' : '');
    l.classList.toggle('ruim', Boolean(erro));
    if (erro) { ruim ??= {l, texto:`${unidade}: ${erro}.`}; continue; }
    if (!texto) { if (atual) mudancas.push({unidade, valor:null}); continue; }
    if (!atual || atual.valor !== valor || atual.inicio !== inicio || atual.fim !== fim) mudancas.push({unidade, valor, inicio, fim});
  }
  $('edErro').textContent = ruim?.texto || '';
  if (ruim) { ruim.l.scrollIntoView({block:'center'}); return; }
  if (!mudancas.length) { $('editor').close(); return; }
  $('edSalvar').disabled = true;
  $('edSalvar').textContent = 'Salvando…';
  try {
    await api('orcamentos', {}, {orcamentos:mudancas});
    registrar('info', `Orçamento salvo: ${mudancas.map(m => m.unidade).join(', ')}`);
    $('editor').close();
    avisar(`Orçamento salvo em ${plural(mudancas.length, 'unidade', 'unidades')}.`, 'ok');
    await buscarOrcamentos({t:Date.now()});   // sem dividir a consulta com ninguém: tem que vir o valor novo
    renderPainel();
  } catch (erro) {
    $('edErro').textContent = erro.message;
  } finally {
    $('edSalvar').disabled = false;
    $('edSalvar').textContent = 'Salvar';
  }
};

// ---- aba Controle Orçamento: consulta mais pesada, só roda com a aba aberta ----
// Mostra um dia de referência: o último do período escolhido no topo, e os 7 dias que terminam nele.
let diaControle = null;        // dia já carregado na tela
const diasControle = new Map();   // dias encerrados já vistos, para voltar na hora
let pedidoControle = 0;
let fracaoDia = 1;
const errosControle = new Set();

const medidor = v => v == null ? '' : `<div class="medidor"><i style="width:${Math.min(v*100,100).toFixed(1)}%"></i><b style="left:${(fracaoDia*100).toFixed(1)}%" title="Parte do dia que já passou"></b></div>`;

const tabUnidades = tabelaOrdenavel('uniCab', 'uniLinhas', [
  {k:'unidade', t:'Unidade', txt:true},
  {k:'orcamento', t:'Orçamento diário', dica:'Campanhas ativas da unidade com conjuntos no período de veiculação hoje'},
  {k:'consumido', t:'Consumido', dica:'Gasto do dia nessas mesmas campanhas'},
  {k:'pct', t:'% consumido', dica:'A marca branca mostra quanto do dia já passou'},
  {k:'alcanceHoje', t:'Alcance hoje', dica:'Todas as campanhas da unidade'},
  {k:'leads', t:'Leads hoje', dica:'Todas as campanhas da unidade, no período escolhido'},
  {k:'alcance7d', t:'Alcance 7 dias', dica:'Últimos 7 dias, contando o dia de referência'},
  {k:'leads7d', t:'Leads 7 dias', dica:'Últimos 7 dias, contando o dia de referência'},
], {k:'pct', dir:-1}, 'Nenhuma unidade encontrada.', u => `
  <td class="esq">${esc(u.unidade)}</td><td>${brl(u.orcamento)}</td><td>${brl(u.consumido)}</td>
  <td class="forte">${pct(u.pct)}${medidor(u.pct)}</td>
  <td>${inteiro(u.alcanceHoje)}</td><td class="forte">${inteiro(u.leads)}</td>
  <td>${inteiro(u.alcance7d)}</td><td class="forte">${inteiro(u.leads7d)}</td>`);

let dadosControle = null;      // última resposta de /api/estrategia

// Junta os leads já carregados pelo Painel: os do período escolhido e os dos 7 dias.
function renderLeadsControle(){
  if (!dadosControle) return;
  const {de, ate} = datas();
  if (diaControle !== ate) return;
  const porUnidade = ({d}) => new Map((d?.unidades || []).map(u => [u.unidade, u.leads]));
  const periodoU = porUnidade(resultado(de, ate)), semana = porUnidade(resultado(somarDias(ate, -6), ate));
  tabUnidades.titulo('leads', `Leads ${quando()}`);
  tabUnidades.mostrar(dadosControle.unidades.map(u => ({...u, pct:razao(u.consumido, u.orcamento), leads:periodoU.get(u.unidade), leads7d:semana.get(u.unidade)})));
}

function renderControle(d, dia){
  const encerrado = dia < hojeBR();
  fracaoDia = encerrado ? 1 : ((Date.now() - 3*36e5) % 864e5) / 864e5;
  tabUnidades.titulo('alcanceHoje', encerrado ? 'Alcance no dia' : 'Alcance hoje');

  const orcamento = somar(d.unidades, 'orcamento'), consumido = somar(d.unidades, 'consumido'), semDiario = somar(d.unidades, 'semDiario'), fora = somar(d.unidades, 'foraDoPeriodo');
  const partes = [
    encerrado ? `Dia ${dataCurta(dia)}, encerrado` : 'Hoje',
    `orçamento diário ${brl(orcamento)}`,
    `consumido ${brl(consumido)} (${pct(razao(consumido, orcamento))})`,
    encerrado ? 'orçamento pela configuração atual' : `${pct(fracaoDia)} do dia já passou`,
  ];
  if (semDiario) partes.push(`${plural(semDiario, 'campanha', 'campanhas')} sem orçamento diário fora da conta`);
  if (fora) partes.push(`${plural(fora, 'conjunto', 'conjuntos')} fora do período não ${fora===1?'conta':'contam'}`);
  const semDados = d.unidades.filter(u => u.orcamento == null);
  if (semDados.length) partes.push(`${semDados.length} de ${d.unidades.length} unidades sem dados de orçamento agora`);
  $('estInfo').textContent = semDados.length === d.unidades.length
    ? `Orçamento indisponível agora: ${semDados[0].erro || 'sem resposta da Meta'}`
    : partes.join(' · ');
  dadosControle = d;
  diaControle = dia;
  renderLeadsControle();
  for (const u of d.unidades) {
    const texto = u.erro && `Controle Orçamento · ${u.unidade}: ${u.erro}`;
    if (texto && !errosControle.has(texto)) { errosControle.add(texto); registrar('erro', texto); }
  }
}

async function carregarControle(){
  const dia = datas().ate, encerrado = dia < hojeBR();
  if (abaAtual !== 'controle' || document.hidden) return;
  carregarHistorico(mesesDe(somarDias(dia, -6), dia));
  if (encerrado && diaControle === dia) { pedidoControle++; renderLeadsControle(); return; }
  if (encerrado && diasControle.has(dia)) { pedidoControle++; renderControle(diasControle.get(dia), dia); return; }
  const pedido = ++pedidoControle;   // só vale a resposta do último dia escolhido
  if (diaControle !== dia) { $('estInfo').textContent = 'Carregando…'; tabUnidades.carregando(); }
  try {
    const d = await api('estrategia', encerrado ? {data:dia} : {});
    if (pedido !== pedidoControle) return;
    if (encerrado && !d.unidades.some(u => u.erro)) diasControle.set(dia, d);
    renderControle(d, dia);
  } catch (e) {
    if (pedido !== pedidoControle) return;
    registrar('erro', 'Falha no Controle Orçamento: ' + e.message);
    $('estInfo').textContent = 'Erro ao buscar dados: ' + e.message;
    if (diaControle !== dia) tabUnidades.mostrar([]);
  }
}

// ---- janela de pessoas redirecionadas pelos links rastreados ----
const diasAtras = n => somarDias(hojeBR(), -n);
const LINKS_AC = [{k:'patos', t:'/patos/'}, {k:'natal', t:'/natal/'}];
const PERIODOS_AC = [
  {k:'dia', t:'Hoje', de:() => diasAtras(0)},
  {k:'7', t:'7 dias', de:() => diasAtras(6)},
  {k:'30', t:'30 dias', de:() => diasAtras(29)},
  {k:'tudo', t:'Tudo', de:() => null},
];
let linkAc = 'patos', periodoAc = 'dia', pedidoAc = 0;
const NOMES_UTM = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
// Anúncio pelo nome; sem nome, pelo ID.
const NIVEIS_AC = [['Campanha','campaign_name','campaign_id'], ['Conjunto','adset_name','adset_id'], ['Anúncio','ad_name','ad_id']];
const rotuloCidade = x => x.cidade ? x.cidade + (x.uf ? ' - ' + x.uf : '') : 'Não identificada';
const botoes = (lista, atual, attr) => lista.map(p => `<button data-${attr}="${p.k}" class="${p.k===atual?'on':''}" aria-pressed="${p.k===atual}">${p.t}</button>`).join('');

function renderAcessos(d){
  const porHora = Array(24).fill(0);
  d.horas.forEach(h => { porHora[h.hora] = h.n; });
  const max = Math.max(1, ...porHora);
  const cel = v => `<td class="esq">${esc(v || '–')}</td>`;
  const num = n => `<td class="forte">${inteiro(n)}</td>`;
  const tabela = (cab, linhas) => `<div class="tabela"><table><thead><tr>${cab.map(c => `<th class="${c==='Pessoas'?'':'esq'}">${c}</th>`).join('')}</tr></thead><tbody>${linhas.join('')}</tbody></table></div>`;
  const anuncio = x => NIVEIS_AC.map(([, nome, id]) => cel(x[nome] || x[id]));
  $('acCorpo').innerHTML = `<div class="kpi main"><div class="l">Pessoas redirecionadas</div><div class="v">${inteiro(d.total)}</div></div>` + (!d.total
    ? '<div class="empty">Ninguém redirecionado neste período.</div>'
    : `<h3 class="secao">Por hora</h3><div class="horas">${porHora.map((n,h) => `<div title="${h}h: ${n}">${n || ''}<i style="height:${(n/max*60).toFixed(1)}px"></i>${h}</div>`).join('')}</div>
      <h3 class="secao">Por UTM</h3>${tabela([...NOMES_UTM, 'Pessoas'], d.utms.map(x => `<tr>${NOMES_UTM.map(k => cel(x[k])).join('')}${num(x.n)}</tr>`))}
      ${d.anuncios.length ? `<h3 class="secao">Por anúncio</h3>${tabela([...NIVEIS_AC.map(n => n[0]), 'Pessoas'], d.anuncios.map(x => `<tr>${anuncio(x).join('')}${num(x.n)}</tr>`))}` : ''}
      <h3 class="secao">Por cidade (aproximada)</h3>${tabela(['Cidade', 'Pessoas'], d.cidades.map(x => `<tr>${cel(rotuloCidade(x))}${num(x.n)}</tr>`))}
      <h3 class="secao">Últimas 100</h3>${tabela(['Horário', 'Cidade', ...NOMES_UTM], d.ultimos.map(x => `<tr>${cel(dataHora(x.criado_em))}${cel(rotuloCidade(x))}${NOMES_UTM.map(k => cel(x[k])).join('')}</tr>`))}`);
}

async function carregarAcessos(){
  const pedido = ++pedidoAc;   // só vale a resposta do último filtro escolhido
  $('acLinks').innerHTML = botoes(LINKS_AC, linkAc, 'l');
  $('acFiltros').innerHTML = botoes(PERIODOS_AC, periodoAc, 'p');
  $('acCorpo').innerHTML = esqueleto('100%', 80);
  try {
    const de = PERIODOS_AC.find(p => p.k === periodoAc).de();
    const d = await api('acessos', {link:linkAc, ...(de ? {de, ate:diasAtras(0)} : {})});
    if (pedido === pedidoAc) renderAcessos(d);
  } catch (e) {
    if (pedido === pedidoAc) $('acCorpo').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}
$('abrirAcessos').onclick = () => { $('acessos').showModal(); carregarAcessos(); };
$('fecharAcessos').onclick = () => $('acessos').close();
$('acAtualizar').onclick = carregarAcessos;
$('acLinks').onclick = e => { const b = e.target.closest('button'); if (b) { linkAc = b.dataset.l; carregarAcessos(); } };
$('acFiltros').onclick = e => { const b = e.target.closest('button'); if (b) { periodoAc = b.dataset.p; carregarAcessos(); } };

// ---- busca e ciclo de atualização ----
async function buscarHoje(extra = {}){
  const dia = hojeBR();
  try {
    const d = await api('leads', extra);
    if (dia !== hojeBR()) return null;   // virou o dia no meio da busca
    leadsHoje = d;
    erroHoje = null;
    processarChegadas(d);
    return d;
  } catch (e) {
    erroHoje = e.message;
    return null;
  }
}
async function buscarOrcamentos(extra = {}){
  try {
    orcamentos = await api('orcamentos', extra);
    erroOrcamentos = null;
  } catch (e) {
    erroOrcamentos = e.message;
    registrar('erro', 'Falha nos orçamentos: ' + e.message);
  }
}

const errosUnidade = {};   // {unidade: mensagem}
function registrarErros(unidades){
  for (const u of unidades) {
    const erro = u.erro || u.erroStatus;
    if (erro && errosUnidade[u.unidade] !== erro) registrar('erro', `${u.unidade}: ${erro}`);
    else if (!erro && errosUnidade[u.unidade]) registrar('info', `${u.unidade} voltou a responder`);
    errosUnidade[u.unidade] = erro;
  }
}

let apagarAviso = null;
function avisar(texto, tipo = ''){
  clearTimeout(apagarAviso);
  const padrao = DEMO ? 'Modo demonstração: números fictícios.' : '';
  $('banner').className = `banner ${texto ? tipo : 'demo'}`;
  $('banner').textContent = texto || padrao;
  $('banner').hidden = !(texto || padrao);
  if (tipo === 'ok') apagarAviso = setTimeout(avisar, 5000, '');
}

// "Atualizado há X s", sempre andando.
function renderStatus(){
  $('dot').className = 'dot ' + (falhou ? 'off' : ultimoOk ? 'on' : '');
  if (!ultimoOk) { $('status').textContent = falhou ? 'Sem conexão' : 'Conectando…'; return; }
  const s = Math.round((Date.now() - ultimoOk) / 1000);
  const ha = s < 3 ? 'agora' : s < 60 ? `há ${s} s` : s < 3600 ? `há ${Math.floor(s/60)} min` : `às ${hora(ultimoOk).slice(0,5)}`;
  $('status').textContent = falhou ? `Sem conexão · último dado ${ha}` : `Atualizado ${ha}`;
}
setInterval(renderStatus, 1000);

let buscando = false, timer = null, diaAberto = hojeBR();
async function ciclo(manual){
  if (buscando) return;
  clearTimeout(timer);
  if (document.hidden && !manual) { timer = setTimeout(ciclo, INTERVALO); return; }   // aba escondida não consulta
  buscando = true;
  $('atualizar').disabled = true;
  const hoje = hojeBR();
  if (hoje !== diaAberto) {
    registrar('info', `Dia ${dataCurta(diaAberto)} encerrado`);
    diaAberto = hoje;
    leadsHoje = null;
    historico.clear();
    renderTudo();
  }
  const inicio = performance.now(), extra = semCache(manual);
  const [d] = await Promise.all([buscarHoje(extra), buscarOrcamentos(extra)]);
  falhou = !d;
  if (d) {
    ultimoOk = Date.now();
    registrarErros(d.unidades);
    registrar(manual ? 'manual' : 'ok', `${d.unidades.filter(u => u.leads != null).length} de ${d.unidades.length} unidades · ${Math.round(performance.now() - inicio)} ms`);
    if (!$('banner').classList.contains('ok')) avisar('');
  } else {
    const erro = erroHoje || 'o dia virou durante a consulta';
    registrar('erro', 'Falha na atualização: ' + erro);
    avisar('Erro ao buscar dados: ' + erro);
  }
  renderStatus();
  renderPainel(Boolean(d) && vendoHoje());
  if (d && Object.keys(novos).length) renderChegadas();
  renderLeadsControle();
  buscando = false;
  $('atualizar').disabled = false;
  timer = setTimeout(ciclo, INTERVALO);
  const {de, ate} = datas();
  carregarHistorico([...new Set([...mesesDe(de, ate), ...mesesComuns()])]);
}
function agendarVirada(){
  const meiaNoite = Date.parse(somarDias(hojeBR(), 1) + 'T00:00:01-03:00');
  setTimeout(() => { ciclo(true); agendarVirada(); }, meiaNoite - Date.now());
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) { ciclo(); carregarControle(); } });
$('atualizar').onclick = () => { ciclo(true); carregarControle(); };
$('sair').onclick = async () => { await fetch('/api/sair', {method:'POST'}).catch(() => {}); location.replace('/login.html'); };

// ---- modo demonstração (?demo) ----
const sorte = (min, max) => min + Math.random()*(max - min);
const demoDados = !DEMO ? [] : ['F. SANTANA','FORTALEZA','MOSSORO','TERESINA','SALVADOR','CAMPINA GRANDE','CARUARU','JOAO PESSOA','NATAL','RECIFE','RIBEIRAO PRETO','BRASILIA','PRAIA GRANDE','CAMPINAS','DOURADOS','MACEIO','PATOS']
  .map((unidade, i) => ({unidade, ativas:3 + i%4, gasto:sorte(80, 300), orcamento:i%5 ? {valor:3000 + i*90, inicio:hojeBR().slice(0,8) + '01', fim:somarDias(hojeBR(), 5)} : null, ritmo:sorte(.8, 1.25),
    anuncios:Array.from({length:3}, (_, a) => ({id:`${i}-${a}`, nome:`Criativo ${a+1}`, conjunto:`Mulheres ${25+a*10}+`, campanha:`[MENSAGENS] Público ${'ABC'[a]}`, leads:Math.floor(sorte(0, 8))}))}));
const demoRespostas = {
  async leads(){
    demoDados.forEach(u => u.anuncios.forEach(a => { if (Math.random() < .05) { a.leads++; u.gasto += sorte(5, 15); } }));
    return {unidades:demoDados.map(u => {
      const leads = somar(u.anuncios, 'leads'), gasto = u.gasto;
      return {unidade:u.unidade, leads, leadsMensagens:leads, gastoMensagens:gasto*.9, gastoTotal:gasto, conversas:leads, m3:Math.round(leads*.3), bloqueios:0,
        campanhasAtivas:u.ativas, anuncios:u.anuncios.map(a => ({...a})), erro:null};
    })};
  },
  async historico({mes}){
    return {unidades:demoDados.map((u, i) => ({unidade:u.unidade, erro:null, dias:Object.fromEntries(Array.from({length:31}, (_, d) => {
      const leads = 4 + (i*3 + d*5)%15, gasto = 90 + (i*7 + d*11)%120;
      return [`${mes}-${String(d+1).padStart(2,'0')}`, {leads, leadsMensagens:leads, gastoMensagens:gasto*.9, gastoTotal:gasto, conversas:leads, m3:Math.round(leads*.3), bloqueios:0}];
    }))}))};
  },
  async orcamentos(_, corpo){
    corpo?.orcamentos.forEach(o => { demoDados.find(u => u.unidade === o.unidade).orcamento = o.valor ? o : null; });
    return {aviso:null, unidades:demoDados.map(({unidade, orcamento, ritmo}) => {
      if (!orcamento) return {unidade, orcamento:null};
      const total = contarDias(orcamento.inicio, orcamento.fim), diasRestantes = Math.max(1, contarDias(hojeBR(), orcamento.fim));
      const decorrido = Math.max(0, 1 - diasRestantes/total), usado = decorrido*ritmo, saldo = orcamento.valor*(1 - usado);
      return {unidade, orcamento, situacao:'corrente', gasto:orcamento.valor*usado, saldo, usado, decorrido, diasRestantes, tetoDia:saldo/diasRestantes, projecao:orcamento.valor*ritmo,
        status:ritmo > 1.15 ? 'vermelho' : ritmo > 1.05 ? 'laranja' : ritmo >= .95 ? 'verde' : 'azul'};
    })};
  },
  async estrategia(){
    return {
      unidades:demoDados.map(u => ({unidade:u.unidade, orcamento:300, consumido:sorte(50, 290), semDiario:0, alcanceHoje:Math.floor(sorte(2e3, 9e3)), alcance7d:Math.floor(sorte(1e4, 4e4))})),
    };
  },
  async acessos(){
    const ultimos = Array.from({length:30}, (_, i) => ({criado_em:new Date(Date.now() - i*17*6e4).toISOString(), utm_source:i%2 ? 'instagram' : null, cidade:['Natal','Patos'][i%2], uf:['RN','PB'][i%2]}));
    return {total:30, ultimos, utms:[{utm_source:'instagram', n:15}, {n:15}], anuncios:[], cidades:[{cidade:'Natal', uf:'RN', n:15}, {cidade:'Patos', uf:'PB', n:15}], horas:[{hora:10, n:12}, {hora:14, n:18}]};
  },
};

abrirAba(location.hash.slice(1));
avisar('');
renderLogs();
renderTudo();
agendarVirada();
ciclo();
carregarControle();
setInterval(carregarControle, INTERVALO_CONTROLE);
