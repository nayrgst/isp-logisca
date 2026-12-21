# ISP Logistica

Sistema web para gestao logistica de equipes tecnicas de ISP, com foco em distribuicao de tecnicos por cidade, controle de OS, operacao por regional e painel administrativo.

## Stack

- Next.js 16 (App Router)
- React 19
- Tailwind CSS
- PostgreSQL
- Prisma
- NextAuth.js
- dnd-kit

## Funcionalidades

- Login com perfis `SUPERVISOR` e `OPERATIONAL`
- Segregacao por regional `DF02` e `DF03`
- Dashboard em formato Kanban por cidade, com planejamento por data (cada dia
  guarda a propria lotacao, duplas, apoio e OS)
- Coluna `Ausente`, agrupada por motivo (ferias, folga, atestado, carro quebrado...)
- Filtros `Todos`, `MEI` e `CLT`, busca por nome/codigo
- OS por tipo: Field, Delivery, Retirada, Liberacao de porta e Interno
- Duplas de tecnicos (a dupla atende toda operacao que pelo menos um dos dois tem)
- Apoio em Serra Dourada e sub-areas da Area Verde (DF02)
- Drag and drop entre cidades
- `Copiar carga`: texto pronto do dia, com o motivo de quem esta ausente
- Central de Textos: encerramento, antecipacao e inconformidade
- Painel ADM para:
  - criar e remover tecnicos
  - criar e remover cidades
  - editar nome, codigo, lotacao padrao, dupla padrao e operacoes do tecnico
  - editar limite de OS
  - zerar as OS de hoje da regional
- Codigo do tecnico opcional na interface

A lotacao e a dupla do Painel ADM sao o padrao do tecnico, usado nos dias que
ainda nao foram mexidos no quadro. O que se muda no quadro vale so para aquele dia.

## Requisitos

- Node `22.22.2`
- npm `9+`
- PostgreSQL acessivel pela aplicacao

O projeto usa `.nvmrc`, entao o ideal e carregar o Node via `nvm`.

## Variaveis de Ambiente

Crie ou ajuste o arquivo `.env` com pelo menos:

```env
DATABASE_URL="postgresql://..."
NEXTAUTH_SECRET="..."
NEXTAUTH_URL="http://localhost:3000"
```

`NEXTAUTH_URL` so e usado fora da Vercel. Na Vercel o next-auth ignora essa
variavel e deriva a origem do header `x-forwarded-host` (porque `VERCEL` esta
sempre setado no ambiente), entao nao ha nada para configurar. Em VPS/Docker
ela e obrigatoria e precisa ser a URL publica real:

```env
NEXTAUTH_URL="https://seu-dominio.com"
```

## Instalar Dependencias

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm use
npm install
```

## Desenvolvimento

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm use
npm run dev
```

Abra:

```text
http://localhost:3000
```

## Build de Producao

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm use
npm run build
```

## Rodar em Producao

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm use
npm start
```

Por padrao, a aplicacao sobe em:

```text
http://localhost:3000
```

## Seed do Banco

Se quiser popular o banco com dados iniciais:

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm use
npx prisma db seed
```

Usuarios criados pelo seed:

- `supervisor.df02@isp.com`
- `supervisor.df03@isp.com`
- `operacional@isp.com` (um login so para a equipe operacional: ve DF02 e DF03
  e troca a regional no select do quadro)

Senha padrao do seed (so para teste local; troque com `npm run logins:criar`):

```text
admin123
```

## Logins e permissoes

| Login | Ve | Pode |
|---|---|---|
| `admin@isp.com` | todas as regionais | tudo: Administracao de qualquer regional, Ausente, tirar OS da carga, Limpar OS |
| `supervisor.<regional>@isp.com` (ex.: `supervisor.df01@isp.com`) | so a regional dele | Administracao da regional, Ausente, tirar OS da carga, Limpar OS |
| `operacional@isp.com` | todas as regionais | mover tecnicos entre cidades da mesma regional; nao mexe em Ausente nem na carga |

Criar ou atualizar os logins (sorteia senhas fortes; o banco guarda so o hash):

```bash
LOGINS_ARQUIVO=~/ISP-logins.txt npm run logins:criar                            # todos
LOGINS_ARQUIVO=~/ISP-logins.txt npm run logins:criar -- supervisor.df01@isp.com  # so um (senha esquecida)
```

As senhas vao para o arquivo (permissao 600) e nao aparecem na tela. Sem
`LOGINS_ARQUIVO`, aparecem na tela uma vez. Nenhuma senha fica no codigo.

O que o supervisor faz no quadro fica valendo mesmo com a atualizacao do Hubsoft:

- tecnico colocado em uma cidade ou em Ausente (arrastando, pelo "Mover" ou
  pela selecao) fica onde foi posto: a sincronizacao nao o realoca e ele nao
  vai para "Sem OS na carga";
- OS tirada da carga ("Ver OS" → abrir a OS → "Tirar da carga") sai da carga
  do tecnico e vai para "OS sem tecnico", ate alguem clicar em "Devolver".

O admin tem o botao **"Restaurar pelo Hubsoft"** no quadro: nas regionais
escolhidas no seletor (ou em todas), desfaz os ajustes dos supervisores de hoje
em diante e deixa o quadro igual ao Hubsoft. Cada tecnico do Hubsoft volta para
a cidade da maioria das OS dele e sai de Ausente; duplas e apoios do dia voltam
ao cadastro; as OS tiradas da carga voltam. Tecnicos so do ISP nao mudam. O
ISP so le o Hubsoft: nada e gravado de volta la.

## Banco local permanente (Linux Mint, sem sudo)

O banco local e um PostgreSQL embutido em `~/.local/isp-logistica/banco`
(dados em `data/`, porta 54329, so localhost), com o Node em
`~/.local/isp-logistica/node`. O `.env` do projeto aponta para ele, e o
`./iniciar_sistema.sh` sobe banco, coletor e ISP juntos.

## Login operacional unico

O operacional nao tem regional propria: ve as duas e escolhe no select do
quadro (a Central de Textos abre na mesma regional). Para juntar os logins
antigos `operacional.df02` e `operacional.df03` num so `operacional@isp.com`
num banco existente (mantem a senha do DF03 e apaga o DF02):

```bash
DATABASE_URL="postgresql://..." npx tsx prisma/scripts/unificar-operacional.ts            # so mostra o plano
DATABASE_URL="postgresql://..." npx tsx prisma/scripts/unificar-operacional.ts --aplicar  # grava
```

Sessoes: o token de login e conferido com o banco a cada 5 minutos. Trocar a
senha de um usuario (ou apagar o usuario) desloga quem estava com ele aberto
em ate 5 minutos — e assim que se tira o acesso de alguem do login
compartilhado.

## Integracao com o Hubsoft

O coletor (`raspagem_de_dados/monitor_os_hubsoft.py`) entra no Hubsoft a cada
10 minutos e grava `ordens_servico_hubsoft.json` e `status_coleta.json` (os dois
com escrita atomica). O ISP observa o JSON (mtime a cada 5 s) e sincroniza o
banco sozinho: tecnicos de todas as regionais (DF, GO, MT...) e as OS com as
etapas Em execucao, Reservada, Nao executada, Reagendada e Finalizada. O quadro
se atualiza sem F5, e o cronometro do cabecalho mostra ha quanto tempo foi a
ultima coleta e quanto falta para a proxima.

Subir tudo no Linux Mint (coletor + ISP, logs em `logs/`):

```bash
./iniciar_sistema.sh            # producao (build + start)
./iniciar_sistema.sh --dev      # desenvolvimento
./iniciar_sistema.sh --so-isp   # so o ISP
```

Credenciais do coletor ficam em `raspagem_de_dados/.env` (`HUBSOFT_USER`,
`HUBSOFT_PASS`) ou na sessao salva em `raspagem_de_dados/sessao_hubsoft/`.
Nada da pasta do coletor vai para o git nem para o pacote do servidor.

Variaveis opcionais do ISP:

- `HUBSOFT_JSON_PATH`: caminho do JSON (padrao: `raspagem_de_dados/ordens_servico_hubsoft.json`).
- `HUBSOFT_STATUS_PATH`: caminho do `status_coleta.json` (padrao: ao lado do JSON).
- `HUBSOFT_SYNC_WATCH=0`: desliga o observador nesta instancia.

Sincronizar na mao: `npm run hubsoft:sync`.

A sincronizacao roda na maquina do coletor, usando o mesmo `DATABASE_URL` da
producao. A Vercel nao enxerga o arquivo: ela so le do banco as OS e o estado
da sincronizacao (por isso o cronometro funciona la tambem).

### Migracao do banco (uma vez, antes do deploy)

`regional` deixou de ser enum para aceitar qualquer regional do Hubsoft:

```bash
npm run db:regional-texto   # converte as colunas para texto, sem perder dados
npx prisma db push          # cria as tabelas do Hubsoft, o papel ADMIN, as marcas de
                            # lotacao manual e a tabela de OS tiradas da carga
npm run logins:criar        # admin, operacional e um supervisor por regional
```

O `db push` avisa sobre o indice unico novo em `technicians.hubsoftId`
(coluna vazia, sem risco). Se esse for o unico aviso, rode
`npx prisma db push --accept-data-loss`. Depois do deploy todos precisam
entrar de novo.

## Deploy (Vercel)

Producao roda na Vercel em `isp-logisca.vercel.app`. O deploy dispara sozinho a
cada push na `main`.

Variaveis a configurar no painel do projeto (Settings -> Environment Variables):

1. `DATABASE_URL` — Postgres (Neon)
2. `NEXTAUTH_SECRET` — segredo de assinatura do JWT

`NEXTAUTH_URL` nao e necessario aqui (ver secao de variaveis acima).

> **Nao** defina `NODE_ENV=production` como variavel de ambiente do projeto.
> A Vercel ja cuida disso no build, e setar manualmente faz o `npm install`
> pular as `devDependencies` (tailwind, typescript, eslint-config-next), o que
> quebra o build inteiro.

Antes de dar push, rodar localmente:

```bash
node_modules/.bin/tsc --noEmit && node_modules/.bin/eslint src && node_modules/.bin/next build
```

## Exemplo de Deploy em VPS (alternativo)

Fora da Vercel, `NEXTAUTH_URL` passa a ser obrigatorio:

```bash
cd /home/nayr/isp-logistica
export NVM_DIR=~/.nvm
. ~/.nvm/nvm.sh
nvm install 22.22.2
nvm use 22.22.2
npm install
npm run build
npm start
```

## Estrutura Importante

- `src/app/dashboard/page.tsx`: dashboard principal
- `src/app/admin/page.tsx`: painel administrativo
- `src/app/actions/technician.ts`: acoes de tecnico
- `src/app/actions/city.ts`: acoes de cidade
- `src/proxy.ts`: protecao de rotas
- `prisma/schema.prisma`: modelagem do banco
- `prisma/seed.ts`: seed inicial

## Observacoes

- O projeto compila com sucesso em producao com `Node 22.22.2`
- O App Router esta em Next 16, entao mantenha esse ambiente alinhado ao `.nvmrc`
- O deploy self-hosted deve preferencialmente usar proxy reverso na frente do `next start`
