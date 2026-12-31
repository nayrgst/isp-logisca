# Comandos do shadcn

Guia de consulta para a repaginada do ISP. Conferido com o shadcn **4.24.1** (31/12/2026).

Todos os comandos rodam **dentro da pasta do projeto** (`/home/xlr8/isp-logisca`), com o Node do projeto:

```bash
export PATH=$HOME/.local/isp-logistica/node/bin:$PATH
cd /home/xlr8/isp-logisca
```

O projeto usa **npm**, então o comando é sempre `npx shadcn@latest ...`.

> Regra de ouro: antes de qualquer comando que altera arquivos, rode a versão de **prévia** (`--dry-run`, `--diff` ou `--view`) para ver o que vai mudar.

---

## Resumo rápido

| Quero… | Comando |
|---|---|
| Instalar o shadcn no projeto | `npx shadcn@latest init` |
| Ver a configuração do projeto | `npx shadcn@latest info` |
| Adicionar um componente | `npx shadcn@latest add button` |
| Adicionar vários de uma vez | `npx shadcn@latest add button card dialog` |
| Ver o que um componente vai mudar, sem instalar | `npx shadcn@latest add button --dry-run` |
| Ver a diferença de um componente já instalado | `npx shadcn@latest add button --diff` |
| Procurar um componente | `npx shadcn@latest search @shadcn -q calendario` |
| Abrir a documentação de um componente | `npx shadcn@latest docs button` |
| Trocar o tema inteiro (cores, fontes, raio) | `npx shadcn@latest apply --preset <código>` |
| Trocar a cor base do tema | `npx shadcn@latest migrate base-color` |
| Trocar a biblioteca de ícones | `npx shadcn@latest migrate icons` |
| Ligar o shadcn ao Claude (MCP) | `npx shadcn@latest mcp init --client claude` |

---

## 1. `init`: instalar o shadcn no projeto

Cria o `components.json`, instala as dependências, cria `src/lib/utils.ts` (função `cn()`) e escreve as variáveis de cor no CSS global (`src/app/globals.css`).

```bash
npx shadcn@latest init                      # pergunta tudo passo a passo
npx shadcn@latest init --preset nova        # já com um estilo pronto
npx shadcn@latest init --preset <código>    # com um tema montado no site (ver "Presets")
npx shadcn@latest init button card dialog   # instala e já adiciona componentes
```

| Opção | O que faz |
|---|---|
| `-p, --preset <nome\|código\|URL>` | Estilo/tema inicial |
| `-b, --base <base>` | Biblioteca por trás dos componentes: `radix`, `base`, `aria` ou `ui-sdk` |
| `-t, --template <template>` | Só para projeto novo: `next`, `vite`, `start`, `react-router`, `astro` |
| `-n, --name <nome>` | Cria um projeto novo com esse nome (não usar no ISP) |
| `-d, --defaults` | Usa o padrão (`next` + `base-nova`) |
| `-f, --force` | Sobrescreve uma configuração que já existe |
| `--reinstall` / `--no-reinstall` | Reinstala (ou não) os componentes já instalados |
| `-y, --yes` | Não pede confirmação |
| `-c, --cwd <pasta>` | Roda em outra pasta |
| `-s, --silent` | Sem mensagens |
| `--rtl` | Suporte a idiomas da direita para a esquerda (não precisamos) |

`npx shadcn@latest create` é a mesma coisa que `init`.

---

## 2. `info`: ver a configuração

Mostra framework, versão do Tailwind, pastas, aliases, biblioteca de ícones, componentes instalados e links da documentação. **Rodar sempre antes de começar uma etapa.**

```bash
npx shadcn@latest info
npx shadcn@latest info --json   # saída em JSON
```

---

## 3. `add`: adicionar componentes

Copia o código do componente para `src/components/ui/`. O código passa a ser **nosso**: dá para editar à vontade.

```bash
npx shadcn@latest add button                 # um componente
npx shadcn@latest add button card dialog     # vários
npx shadcn@latest add --all                  # todos (não recomendado: traz muita coisa)
npx shadcn@latest add @magicui/shimmer-button   # de outro catálogo (registry)
npx shadcn@latest add dono/repo/item         # de um catálogo público no GitHub
```

| Opção | O que faz |
|---|---|
| `-o, --overwrite` | Sobrescreve arquivos que já existem |
| `-p, --path <pasta>` | Salva em outra pasta |
| `-a, --all` | Adiciona todos os componentes |
| `-y, --yes` | Não pede confirmação |
| `-s, --silent` | Sem mensagens |
| `-c, --cwd <pasta>` | Roda em outra pasta |
| `--dry-run` | **Prévia:** mostra o que faria, sem gravar nada |
| `--diff [arquivo]` | Prévia com a diferença dos arquivos (ex.: `--diff globals.css`) |
| `--view [arquivo]` | Prévia mostrando o conteúdo dos arquivos |

Exemplos de prévia:

```bash
npx shadcn@latest add button --dry-run
npx shadcn@latest add button --diff
npx shadcn@latest add button --diff button.tsx
npx shadcn@latest add button --view
npx shadcn@latest add sidebar --diff globals.css
```

> Para comparar um componente nosso com a versão nova do shadcn, use `add <componente> --diff`. O comando `diff` antigo foi descontinuado.

---

## 4. `search` / `list`: procurar componentes

```bash
npx shadcn@latest search @shadcn                    # lista tudo do catálogo oficial
npx shadcn@latest search @shadcn -q table           # busca por nome
npx shadcn@latest search @shadcn -t ui              # só componentes de interface
npx shadcn@latest search @shadcn -t block           # blocos prontos (telas, sidebars, logins…)
npx shadcn@latest search @shadcn -q chart --json    # resultado em JSON
```

| Opção | O que faz |
|---|---|
| `-q, --query <texto>` | O que procurar |
| `-t, --type <tipo>` | Filtra: `ui`, `block`, `hook`… (separados por vírgula) |
| `-l, --limit <n>` | Máximo de itens (padrão 100) |
| `-o, --offset <n>` | Pula os primeiros itens |
| `--json` | Saída em JSON |

`npx shadcn@latest list` é a mesma coisa que `search`.

---

## 5. `view`: ver um item do catálogo

Mostra os detalhes e o código de um item, sem relação com o projeto.

```bash
npx shadcn@latest view @shadcn/button
npx shadcn@latest view dono/repo/item
```

> Para ver o que muda **no ISP**, prefira `add <componente> --dry-run`.

---

## 6. `docs`: documentação e exemplos

```bash
npx shadcn@latest docs button
npx shadcn@latest docs input select calendar
```

Devolve os links da documentação, dos exemplos e da API de cada componente.

---

## 7. `apply`: aplicar um tema (preset) em projeto já instalado

Troca de uma vez **cores, fontes, variáveis do CSS e o visual dos componentes** já instalados.

```bash
npx shadcn@latest apply --preset <código>
npx shadcn@latest apply <código>        # forma curta
npx shadcn@latest apply                 # oferece abrir o montador de temas no site
```

| Opção | O que faz |
|---|---|
| `--preset <nome\|código\|URL>` | Tema a aplicar |
| `-y, --yes` | Não pede confirmação |
| `-c, --cwd <pasta>` | Roda em outra pasta |
| `-s, --silent` | Sem mensagens |

**Trocar de tema depois de já ter componentes:**

| Situação | Comando |
|---|---|
| Não mexemos nos componentes: pode sobrescrever | `npx shadcn@latest apply --preset <código>` |
| Mexemos nos componentes: só config e cores | `npx shadcn@latest init --preset <código> --force --no-reinstall` |

---

## 8. `preset`: lidar com códigos de tema

Os temas são montados no site **https://ui.shadcn.com/create**, que gera um código (ex.: `a2r6bw`).

```bash
npx shadcn@latest preset decode <código>   # mostra o que o código contém
npx shadcn@latest preset resolve           # mostra o tema atual do projeto (alias: info)
npx shadcn@latest preset url <código>      # gera o link do montador para esse código
npx shadcn@latest preset open <código>     # abre o código no navegador
```

Formas de passar um tema para `--preset`:

1. **Nome:** `nova`, `lyra`, `vega`…
2. **Código:** `a2r6bw`
3. **Link:** `"https://ui.shadcn.com/init?base=radix&style=nova&..."`

---

## 9. `migrate`: migrações automáticas

```bash
npx shadcn@latest migrate --list                          # lista as migrações
npx shadcn@latest migrate base-color --from slate --to zinc   # troca a cor base do tema (nomes de exemplo)
npx shadcn@latest migrate icons --from lucide --to tabler     # troca a biblioteca de ícones (nomes de exemplo)
npx shadcn@latest migrate cn                              # troca clsx/tailwind-merge por cn()
npx shadcn@latest migrate radix                           # passa a usar o pacote radix-ui
npx shadcn@latest migrate rtl                             # suporte a direita-para-esquerda
npx shadcn@latest migrate icons src/components/ui/button.tsx  # só num arquivo ou padrão
```

| Opção | O que faz |
|---|---|
| `-l, --list` | Lista as migrações |
| `-f, --from <nome>` | Cor base ou biblioteca de ícones de origem |
| `-t, --to <nome>` | Cor base ou biblioteca de ícones de destino |
| `-y, --yes` | Não pede confirmação |
| `-c, --cwd <pasta>` | Roda em outra pasta |

---

## 10. `mcp`: ligar o shadcn ao Claude

Deixa o Claude consultar o catálogo do shadcn direto (buscar, ver e instalar componentes).

```bash
npx shadcn@latest mcp init --client claude
```

Clientes aceitos: `claude`, `cursor`, `vscode`, `codex`, `opencode`.

---

## 11. `registry`: catálogos extras

```bash
npx shadcn@latest registry add @nome      # adiciona um catálogo extra ao components.json
npx shadcn@latest registry validate       # valida um catálogo próprio
```

---

## 12. `build`: montar um catálogo próprio

Só se um dia quisermos publicar componentes nossos para outros projetos.

```bash
npx shadcn@latest build                    # lê ./registry.json e gera ./public/r
npx shadcn@latest build -o ./public/r      # escolhe a pasta de saída
```

---

## 13. `eject`: deixar de depender do pacote shadcn

Copia o `shadcn/tailwind.css` para dentro do projeto e remove a dependência do pacote `shadcn`.

```bash
npx shadcn@latest eject
```

> Use só se tiver um motivo claro: depois disso, as atualizações do tema passam a ser manuais.

---

## Componentes oficiais disponíveis (shadcn 4.24.1)

`accordion` · `alert` · `alert-dialog` · `aspect-ratio` · `attachment` · `avatar` · `badge` · `breadcrumb` · `bubble` · `button` · `button-group` · `calendar` · `card` · `carousel` · `chart` · `checkbox` · `collapsible` · `combobox` · `command` · `context-menu` · `dialog` · `direction` · `drawer` · `dropdown-menu` · `empty` · `field` · `form` · `hover-card` · `input` · `input-group` · `input-otp` · `item` · `kbd` · `label` · `marker` · `menubar` · `message` · `message-scroller` · `native-select` · `navigation-menu` · `pagination` · `popover` · `progress` · `radio-group` · `resizable` · `scroll-area` · `select` · `separator` · `sheet` · `sidebar` · `skeleton` · `slider` · `sonner` · `spinner` · `switch` · `table` · `tabs` · `textarea` · `toggle` · `toggle-group` · `tooltip`

Lista sempre atualizada: `npx shadcn@latest search @shadcn -t ui`.

---

## Ajuda do próprio comando

```bash
npx shadcn@latest --help
npx shadcn@latest <comando> --help    # ex.: npx shadcn@latest add --help
npx shadcn@latest --version
```

Documentação oficial: https://ui.shadcn.com/docs/cli
