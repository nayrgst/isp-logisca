/** @type {import('next').NextConfig} */
const nextConfig = {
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
