// Rota serverless (Vercel): POST /api/sair. Encerra a sessão deste navegador.
const { cookieVazio } = require('../lib/sessao');

module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ erro: 'Método não permitido.' }); return; }
  res.setHeader('Set-Cookie', cookieVazio());
  res.status(200).json({ ok: true });
};
