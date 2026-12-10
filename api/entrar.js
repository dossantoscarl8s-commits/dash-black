// Rota serverless (Vercel): /api/entrar
// GET informa se o login está configurado e se pede usuário. POST confere a senha e abre a sessão.

const { configuracao, criarCookie, credenciaisCorretas } = require('../lib/sessao');

// Freio contra tentativa e erro. Vale por instância do servidor, então é um complemento da senha
// forte, não um substituto.
const MAX_FALHAS = 10;
const JANELA = 15 * 60 * 1000;
const ESPERA = 700;
const falhas = new Map();   // ip → {n, desde}

function falhasDe(ip) {
  const f = falhas.get(ip);
  if (f && Date.now() - f.desde < JANELA) return f;
  if (falhas.size > 5000) falhas.clear();
  const nova = { n: 0, desde: Date.now() };
  falhas.set(ip, nova);
  return nova;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { pronta, usuario } = configuracao();
  if (req.method === 'GET') { res.status(200).json({ pronta, pedeUsuario: Boolean(usuario) }); return; }
  if (req.method !== 'POST') { res.status(405).json({ erro: 'Método não permitido.' }); return; }
  if (!pronta) { res.status(503).json({ erro: 'Login ainda não configurado no Vercel.' }); return; }

  const f = falhasDe(req.headers['x-real-ip'] || 'desconhecido');
  if (f.n >= MAX_FALHAS) { res.status(429).json({ erro: 'Muitas tentativas. Espere 15 minutos.' }); return; }

  let corpo;
  try { corpo = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch (_) { corpo = null; }
  if (!(await credenciaisCorretas(String(corpo?.usuario ?? '').trim(), String(corpo?.senha ?? '')))) {
    f.n += 1;
    await new Promise(ok => setTimeout(ok, ESPERA));
    res.status(401).json({ erro: usuario ? 'Usuário ou senha incorretos.' : 'Senha incorreta.' });
    return;
  }
  f.n = 0;
  res.setHeader('Set-Cookie', await criarCookie());
  res.status(200).json({ ok: true });
};
