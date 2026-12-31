# "Iniciar mudança total": repaginada do ISP com shadcn

Quando o usuário disser **"iniciar mudança total"**, é este o plano. Ele começa do zero, com a instalação do shadcn, e termina com **todo o ISP no visual do shadcn**, inclusive as cores. Nada do visual atual precisa ser mantido.

Registrado em 31/12/2026. Comandos detalhados: [COMANDOS.md](./COMANDOS.md).

---

## Decisões já tomadas

- **Tudo em shadcn:** componentes, cores, fontes, raios e sombras. O visual próprio de hoje sai inteiro.
- **Feito em conjunto:** cada etapa é mostrada (print/tela) e aprovada antes da próxima.
- **Comportamento não muda:** regras do quadro, cargas, bloqueios, relatórios e permissões ficam iguais. Só o visual muda.

## Decisões a tomar no início (perguntar ao usuário)

1. **Tema (preset):** montar no site https://ui.shadcn.com/create (estilo, cor, fonte, raio) e trazer o código. Ou escolher um estilo pronto (`nova`, `vega`, `lyra`…).
2. **Claro, escuro ou os dois:** hoje o ISP é só escuro. Com shadcn dá para ter os dois com um botão de troca.
3. **Biblioteca por trás (base):** `radix` (mais usada, mais exemplos) ou `base` (Base UI). Recomendação: `radix`.
4. **Ícones:** hoje são SVGs escritos à mão. O shadcn usa `lucide-react` por padrão.

---

## Etapa 0: preparar

- [ ] Criar o ramo `repaginada-shadcn` (nada vai para produção até o fim de cada fase aprovada).
- [ ] Ler `node_modules/next/dist/docs/` nos pontos que a instalação tocar (Next 16.5 tem mudanças; ver AGENTS.md).
- [ ] Tirar prints de todas as telas atuais (para comparar depois).
- [ ] Rodar `npx shadcn@latest info` para conferir o que o shadcn detecta (Next 16, Tailwind 4, `src/`, alias `@/`).

## Etapa 1: instalar o shadcn

```bash
export PATH=$HOME/.local/isp-logistica/node/bin:$PATH
cd /home/xlr8/isp-logisca
npx shadcn@latest init --preset <código-do-tema> --base radix
npx shadcn@latest info
```

O que muda:
- cria `components.json` e `src/lib/utils.ts` (`cn()`);
- escreve as variáveis de cor do shadcn em `src/app/globals.css`;
- instala as dependências (radix, class-variance-authority, tailwind-merge, lucide-react…).

> Atenção: `src/components/ui/` já tem componentes nossos com nomes iguais aos do shadcn (Button, Badge, Skeleton, Spinner). Antes de adicionar os do shadcn, renomear os nossos para `src/components/legacy/` (ou usar `--path`), para não haver conflito durante a troca.

Conferir: `npx tsc --noEmit && npm run -s lint`, abrir o dev e ver que nada quebrou.

## Etapa 2: cores (tema)

Trocar os tokens próprios pelos do shadcn. Mapa inicial (o valor final vem do tema escolhido):

| Token atual (globals.css) | Token shadcn |
|---|---|
| `canvas` | `background` |
| `surface`, `surface-raised` | `card` |
| `overlay` | `popover` |
| `surface-hover` | `accent` |
| `ink` | `foreground` |
| `ink-muted`, `ink-subtle` | `muted-foreground` |
| `line`, `line-strong` | `border`, `input` |
| `brand`, `brand-strong`, `brand-soft` | `primary`, `ring` |
| `danger` | `destructive` |
| `ok`, `warn`, `support`, `absent`, `area` | variáveis novas no tema (`--success`, `--warning`…) |
| `os-field`, `os-delivery`, `os-pickup`, `os-door`, `os-corrective`, `os-internal` | `chart-1` … `chart-5` + uma extra |
| `radius-card`, `radius-control`, `radius-panel` | `radius` (escala do shadcn) |
| `shadow-*` | sombras do tema |
| animações próprias (`pop`, `rise`, `shimmer`…) | animações dos componentes shadcn; manter só as do quadro que fizerem falta |

No fim desta etapa, nenhum arquivo usa mais as classes antigas (`bg-canvas`, `text-ink`, `border-line`…).

## Etapa 3: componentes base

Adicionar e trocar os componentes de `src/components/ui/`:

```bash
npx shadcn@latest add button badge card dialog alert-dialog dropdown-menu popover \
  select combobox calendar input textarea field label checkbox switch tabs table \
  tooltip sonner spinner skeleton separator scroll-area sheet toggle toggle-group
```

| Hoje | shadcn |
|---|---|
| `Button` | `button` (+ `spinner` para carregando) |
| `Badge` | `badge` |
| `ChipButton` | `toggle` / `toggle-group` |
| `ConfirmDialog` e `window.confirm` | `alert-dialog` |
| `DatePicker` | `calendar` + `popover` |
| `TimePicker` | `popover` + `select` (ou `input` com hora), com segundos |
| `Toast` | `sonner` |
| `Spinner`, `Skeleton` | `spinner`, `skeleton` |
| `MoveMenu` | `dropdown-menu` |
| `RegionalPicker` | `select` / `combobox` |
| `GreenAreaPicker` | `combobox` (vários) |
| `SelectionMark` | `checkbox` |
| `OSField` (quadros Field/Delivery…) | `card` pequeno + `badge` |
| Campos de formulário | `field` + `input` / `textarea` |
| Tabelas (bloqueios, relatórios, histórico) | `table` |
| Abas (bloqueio/desbloqueio, relatórios) | `tabs` |
| Gráficos dos relatórios | `chart` |
| Popovers de OS (`OsListPopover`) | `popover` ou `sheet` |

## Etapa 4: tela por tela

Ordem sugerida (da mais simples para a mais complexa), com aprovação a cada tela:

1. [ ] **Login** (`src/app/login`)
2. [ ] **Cabeçalho e rodapé** (`DashboardHeader`, `Footer`, `SyncTimerWidget`): menu com `navigation-menu`
3. [ ] **Central de Textos / Encerramento de OS** (`encerramento-os`, `ClosurePanel`)
4. [ ] **Bloqueio de carga** (`bloqueio-carga`, `TimeBlockPanel`)
5. [ ] **Relatórios** (`relatorios`, `ReportView`, `ReportMenu`): `chart`, `tabs`, `table`
6. [ ] **Administração** (`admin`, `AdminPanel`)
7. [ ] **Histórico** (`admin/historico`)
8. [ ] **Dashboard / quadro** (`KanbanBoard`, `CityColumn`, `TechnicianCard`, `TechnicianGroupCard`, `RegionalDeskColumn`, painéis do Hubsoft, alertas, `BlockCheck`). É o maior: fazer por partes (filtros → colunas → cards → painéis → alertas).

## Etapa 5: conferir

A cada tela:
- [ ] `npx tsc --noEmit && npm run -s lint`
- [ ] Abrir no dev (porta 3001) com admin e com um supervisor; tirar print e comparar.
- [ ] Testar arrastar e soltar, menus, popovers e formulários da tela.
- [ ] Conferir no celular (tela estreita).

## Etapa 6: limpar e publicar

- [ ] Apagar `src/components/legacy/` e os tokens antigos do `globals.css`.
- [ ] Procurar restos: `grep -rn "bg-canvas\|text-ink\|border-line\|rounded-card\|shadow-popover" src` (deve vir vazio).
- [ ] Juntar o ramo, publicar (Vercel) e reiniciar o notebook.
- [ ] Registrar no Palácio de Memória.

---

## Cuidados

- Não mexer em regras de negócio junto com o visual (commits separados).
- Componentes do shadcn viram código nosso: dá para ajustar, mas sem pintar cor fixa (usar os tokens do tema).
- A skill `shadcn` (em `~/.claude/skills/shadcn`) traz as regras do shadcn: usar `gap` em vez de `space-y`, `cn()`, tokens semânticos, `FieldGroup` em formulários, título em todo `Dialog`/`Sheet`.
- Usar `--dry-run`/`--diff` antes de comandos que sobrescrevem arquivos.
