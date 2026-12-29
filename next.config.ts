const isDev = process.env.NODE_ENV !== 'production';

/* Política de conteúdo: o site só carrega script, estilo, fonte e imagem do
   próprio domínio e não pode ser aberto dentro de outro site (frame-ancestors).
   'unsafe-inline' em script é exigido pelo Next sem nonce (os dados da página
   vão em <script> inline); 'unsafe-eval' só em dev, onde o React usa eval. */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  // HSTS: o navegador passa a usar só HTTPS neste domínio por 2 anos.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Não anuncia "X-Powered-By: Next.js" (versão/tecnologia do servidor).
  poweredByHeader: false,
  // Sem mapas de código no navegador: o F12 só mostra o código compactado.
  productionBrowserSourceMaps: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Sem `experimental.serverActions.allowedOrigins` de propósito: o Next já
  // aceita Server Actions same-origin, então dev (localhost:3000) e produção
  // funcionam sem configuração. A lista serve só para origens EXTRA (proxy
  // reverso) — listar localhost aqui liberaria a máquina de qualquer dev para
  // disparar Server Actions cross-origin contra produção.
  turbopack: {
    root: __dirname,
  },
  // O motor de sincronização lê o JSON do coletor por caminho dinâmico, o que
  // faz o tracing considerar o projeto inteiro. A pasta do coletor (50 MB de
  // OS, cookies da sessão do Hubsoft, venv) nunca pode ir para o pacote do
  // servidor: o arquivo é lido do disco da máquina do coletor em tempo de execução.
  outputFileTracingExcludes: {
    '/*': ['./raspagem_de_dados/**/*'],
    'next-server': ['./raspagem_de_dados/**/*'],
  },
};

module.exports = nextConfig;
