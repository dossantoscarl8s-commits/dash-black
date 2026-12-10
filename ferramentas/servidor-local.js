// Servidor local para testar sem o Vercel: node ferramentas/servidor-local.js
// Lê o .env.local, passa tudo pelo middleware e chama as rotas de /api como o Vercel faz.
// Com META_FALSA=1 a Meta e a planilha são simuladas na memória (testes/simulacao.js).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const PORTA = Number(process.env.PORTA) || 4170;
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

try { process.loadEnvFile(path.join(RAIZ, '.env.local')); } catch (_) { console.log('Sem .env.local: o login vai avisar que falta configurar.'); }

// Acrescenta à resposta do Node os atalhos que o Vercel oferece.
function adaptar(res) {
  res.status = codigo => { res.statusCode = codigo; return res; };
  res.json = corpo => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(corpo)); };
}

async function lerCorpo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes).toString();
}

async function atender(middleware, req, res) {
  const url = new URL(req.url, `http://localhost:${PORTA}`);
  const passagem = await middleware(new Request(url, { method: req.method, headers: { cookie: req.headers.cookie || '' } }));
  const cookie = passagem.headers.get('set-cookie');
  if (cookie) res.setHeader('Set-Cookie', cookie);
  if (!passagem.headers.has('x-middleware-next')) {
    passagem.headers.forEach((v, k) => res.setHeader(k, v));
    res.statusCode = passagem.status;
    res.end(await passagem.text());
    return;
  }

  adaptar(res);
  const rota = /^\/api\/([a-z]+)$/.exec(url.pathname);
  if (rota && fs.existsSync(path.join(RAIZ, 'api', rota[1] + '.js'))) {
    req.query = Object.fromEntries(url.searchParams);
    req.body = await lerCorpo(req);
    await require(`../api/${rota[1]}.js`)(req, res);
    return;
  }
  const arquivo = path.join(RAIZ, url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname);
  if (!arquivo.startsWith(RAIZ) || path.basename(arquivo).startsWith('.') || !fs.existsSync(arquivo) || !fs.statSync(arquivo).isFile()) {
    res.status(404).end('Não encontrado');
    return;
  }
  res.setHeader('Content-Type', `${TIPOS[path.extname(arquivo)] || 'application/octet-stream'}; charset=utf-8`);
  res.end(fs.readFileSync(arquivo));
}

async function iniciar(porta = PORTA) {
  if (process.env.META_FALSA) require('../testes/simulacao').instalar();
  const { default: middleware } = await import('../middleware.js');
  const servidor = http.createServer((req, res) => atender(middleware, req, res).catch(e => {
    console.error(e);
    if (!res.headersSent) res.statusCode = 500;
    res.end('Erro interno');
  }));
  await new Promise(ok => servidor.listen(porta, '127.0.0.1', ok));
  return servidor;
}

module.exports = { iniciar };
if (require.main === module) iniciar().then(() => console.log(`Painel em http://localhost:${PORTA}`));
