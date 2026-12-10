// Sessão do painel: um cookie assinado com a hora em que vence. Cada acesso renova o prazo.
// Usa só Web Crypto, para rodar igual no middleware (edge) e nas rotas /api (Node).

const COOKIE = 'dash_sessao';
const VALIDADE_S = 24 * 3600;   // 24 h sem acesso
const MIN_SEGREDO = 16;

const codificador = new TextEncoder();

function configuracao() {
  const { DASH_USER = '', DASH_PASSWORD = '', AUTH_SECRET = '' } = process.env;
  return { usuario: DASH_USER, senha: DASH_PASSWORD, segredo: AUTH_SECRET, pronta: Boolean(DASH_PASSWORD) && AUTH_SECRET.length >= MIN_SEGREDO };
}

const chaveHmac = texto =>
  crypto.subtle.importKey('raw', codificador.encode(texto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

// Usuário e senha entram na chave: trocar a senha no Vercel derruba todas as sessões abertas.
const chaveSessao = c => chaveHmac(JSON.stringify([c.segredo, c.usuario, c.senha]));

const paraHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const deHex = s => new Uint8Array((s.match(/../g) || []).map(h => parseInt(h, 16)));

const montarCookie = (valor, idade) => `${COOKIE}=${valor}; Path=/; Max-Age=${idade}; HttpOnly; Secure; SameSite=Lax`;

async function criarCookie(agora = Date.now()) {
  const vence = String(agora + VALIDADE_S * 1000);
  const assinatura = await crypto.subtle.sign('HMAC', await chaveSessao(configuracao()), codificador.encode(vence));
  return montarCookie(`${vence}.${paraHex(assinatura)}`, VALIDADE_S);
}

const cookieVazio = () => montarCookie('', 0);

async function sessaoValida(cabecalhoCookie, agora = Date.now()) {
  const c = configuracao();
  if (!c.pronta) return false;
  const par = (cabecalhoCookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
  const [, vence, assinatura] = /^(\d{13})\.([0-9a-f]{64})$/.exec(par ? par.slice(COOKIE.length + 1) : '') || [];
  if (!vence || Number(vence) < agora) return false;
  return crypto.subtle.verify('HMAC', await chaveSessao(c), deHex(assinatura), codificador.encode(vence));
}

// Compara pelo HMAC, para o tempo de resposta não revelar quanto do texto está certo.
async function credenciaisCorretas(usuario, senha) {
  const c = configuracao();
  if (!c.pronta) return false;
  const chave = await chaveHmac(c.segredo);
  const texto = (u, s) => codificador.encode(JSON.stringify([c.usuario ? u : '', s]));
  const esperado = await crypto.subtle.sign('HMAC', chave, texto(c.usuario, c.senha));
  return crypto.subtle.verify('HMAC', chave, esperado, texto(usuario, senha));
}

// Segunda barreira: o middleware já bloqueia antes, mas a rota também confere a sessão.
const protegida = rota => async (req, res) => {
  if (!(await sessaoValida(req.headers.cookie))) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({ erro: 'Sessão encerrada. Entre de novo.' });
    return;
  }
  await rota(req, res);
};

module.exports = { configuracao, criarCookie, cookieVazio, sessaoValida, credenciaisCorretas, protegida };
