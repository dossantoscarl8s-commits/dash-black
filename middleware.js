// Roda antes de tudo no Vercel, inclusive do cache da CDN: sem sessão válida, nada do painel sai.
// Com sessão, renova o cookie, e as 24 h voltam a contar do último acesso.

import sessao from './lib/sessao.js';
import LINKS from './lib/links.js';

const PUBLICOS = new Set([
  '/login.html', '/estilo.css', '/rastreio.js', '/api/entrar',
  ...LINKS.flatMap(l => [`/${l}`, `/${l}/`, `/${l}/index.html`]),
]);

// Os links rastreados registram o acesso de quem não tem login; a consulta dos acessos é fechada.
const publico = (metodo, caminho) => PUBLICOS.has(caminho) || (metodo === 'POST' && caminho === '/api/acessos');

const seguir = cabecalhos => new Response(null, { headers: { 'x-middleware-next': '1', ...cabecalhos } });

export default async function middleware(request) {
  const { pathname } = new URL(request.url);
  if (publico(request.method, pathname)) return seguir();
  if (await sessao.sessaoValida(request.headers.get('cookie'))) {
    // Sair apaga o cookie; renovar aqui desfaria isso.
    return pathname === '/api/sair' ? seguir() : seguir({ 'Set-Cookie': await sessao.criarCookie() });
  }
  if (pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ erro: 'Sessão encerrada. Entre de novo.' }), {
      status: 401, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  return new Response(null, { status: 302, headers: { Location: '/login.html', 'Cache-Control': 'no-store' } });
}
