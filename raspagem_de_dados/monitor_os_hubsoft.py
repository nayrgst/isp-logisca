import json
import os
import re
import shutil
import sys
import time
from collections import Counter
from datetime import datetime, timedelta
from getpass import getpass
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from playwright.sync_api import sync_playwright

# ================= CONFIGURAÇÕES =================
URL_OS = "https://allrede.hubsoft.com.br/atendimento_os/ordem_servico"

# Caminhos relativos à pasta do script (e não ao diretório de onde ele foi
# chamado): o iniciar_sistema.sh e o ISP sempre acham os arquivos no mesmo lugar.
PASTA_BASE = os.path.dirname(os.path.abspath(__file__))
PASTA_SESSAO = os.path.join(PASTA_BASE, "sessao_hubsoft")

ARQUIVO_JSON = os.path.join(PASTA_BASE, "ordens_servico_hubsoft.json")
ARQUIVO_DEBUG_FILTRO = os.path.join(PASTA_BASE, "debug_filtro_headless.png")
ARQUIVO_STATUS = os.path.join(PASTA_BASE, "status_coleta.json")  # alimenta o cronômetro do ISP

NAVEGADOR_INVISIVEL = True          # True = roda oculto sem abrir janela na tela
INTERVALO_MINUTOS = 10              # Atualiza a cada 10 minutos
DIAS_ANTES = 10                      # Consulta a partir de 10 dias antes de hoje
DIAS_DEPOIS = 7                      # ... até 7 dias depois de hoje
DIAS_RETENCAO_FINALIZADAS = DIAS_ANTES  # Mantém OS finalizada pelo mesmo período consultado (10 dias) e depois exclui
HORAS_SEM_VERIFICACAO = 48          # Remove OS que não voltam na consulta há mais de 48h
LOTES_TURBO_TESTE = (500, 250, 100, 50)
MAX_PAGINAS_SEGURANCA = 5000

# Apenas os 3 status solicitados (exclui aguardando_aprovacao)
STATUS_PERMITIDOS = (
    "pendente",
    "aguardando_agendamento",
    "finalizado",
)
STATUS_DESMARCAR = (
    "aguardando_aprovacao",
)
# =================================================

CAMPOS_VOLATEIS = {
    "minutos_em_aberto",
    "tempo_restante",
    "percentual_tempo_restante",
    "inicio_execucao",
    "data_atualizacao_br",
    "data_atualizacao_timestamp",
    "atendimento.minutos_em_aberto",
    "atendimento.tempo_restante",
    "atendimento.percentual_tempo_restante",
    "atendimento.percentual_color_class",
    "atendimento.data_cadastro_br",
    "atendimento.data_cadastro_timestamp",
    "atendimento.atendimento_slas",
    "_controle_primeira_coleta",
    "_controle_ultima_alteracao",
    "_controle_ultima_verificacao",
    "_controle_data_finalizacao",
}


# ================= ENXUGAMENTO DAS OS =================
# O HubSoft devolve cada OS com ~20 KB (anexos, SLAs, 4 endereços completos,
# fotos dos técnicos...). Com a janela de 17 dias são ~15 mil OS e o coletor
# chegou a 2,6 GB de RAM e foi morto pelo sistema (OOM). Guardamos só o que o
# ISP (src/lib/hubsoft/parse.ts) e este coletor usam.

def _so(d, chaves):
    if not isinstance(d, dict):
        return d
    return {k: d[k] for k in chaves if k in d}


def _enxugar_endereco(end):
    if not isinstance(end, dict):
        return end
    novo = _so(end, ("id_endereco_numero", "endereco", "numero", "bairro", "cep", "complemento", "referencia"))
    cidade = end.get("cidade")
    if isinstance(cidade, dict):
        novo["cidade"] = _so(cidade, ("id_cidade", "nome"))
        estado = cidade.get("estado")
        if isinstance(estado, dict):
            novo["cidade"]["estado"] = _so(estado, ("sigla",))
    return novo


def _enxugar_usuario(u):
    return _so(u, ("id", "name", "display"))


def enxugar_os(item):
    if not isinstance(item, dict) or item.get("_enxuta"):
        return item
    novo = {}
    for k, v in item.items():
        # Campos simples (datas, status, descrições) são pequenos: ficam todos.
        if not isinstance(v, (dict, list)):
            novo[k] = v
    novo["_enxuta"] = True

    tipo = item.get("tipo_ordem_servico")
    if tipo is not None:
        novo["tipo_ordem_servico"] = _so(tipo, ("id_tipo_ordem_servico", "descricao", "destino", "display"))
    prio = item.get("prioridade")
    if prio is not None:
        novo["prioridade"] = _so(prio, ("id_prioridade", "descricao", "display"))
    motivo = item.get("motivo_fechamento")
    if motivo is not None:
        novo["motivo_fechamento"] = _so(motivo, ("id_motivo_fechamento", "descricao", "display"))
    if "usuario_abertura" in item:
        novo["usuario_abertura"] = _enxugar_usuario(item.get("usuario_abertura"))

    tecnicos = item.get("tecnicos")
    if isinstance(tecnicos, list):
        novo["tecnicos"] = [_enxugar_usuario(t) for t in tecnicos]
    ost = item.get("ordem_servico_tecnico")
    if isinstance(ost, list):
        novo["ordem_servico_tecnico"] = [
            {**_so(t, ("id_ordem_servico_tecnico", "id_usuario")), "usuario": _enxugar_usuario(t.get("usuario"))}
            if isinstance(t, dict) else t
            for t in ost
        ]

    cs = item.get("cliente_servico")
    if isinstance(cs, dict):
        ncs = _so(cs, ("id_cliente_servico", "id_cliente", "id_servico", "display", "endereco_numero_completo"))
        if "cliente" in cs:
            ncs["cliente"] = _so(cs.get("cliente"), ("id_cliente", "codigo_cliente", "nome_razaosocial", "display"))
        if "servico" in cs:
            ncs["servico"] = _so(cs.get("servico"), ("id_servico", "descricao"))
        if "servico_status" in cs:
            ncs["servico_status"] = _so(cs.get("servico_status"), ("descricao", "display"))
        inst = cs.get("endereco_instalacao")
        if isinstance(inst, dict):
            ncs["endereco_instalacao"] = {"endereco_numero": _enxugar_endereco(inst.get("endereco_numero"))}
        enderecos = cs.get("cliente_servico_endereco")
        if isinstance(enderecos, list):
            ncs["cliente_servico_endereco"] = [
                {"tipo": e.get("tipo"), "endereco_numero": _enxugar_endereco(e.get("endereco_numero"))}
                for e in enderecos
                if isinstance(e, dict) and str(e.get("tipo") or "").lower() == "instalacao"
            ]
        novo["cliente_servico"] = ncs
    elif "cliente_servico" in item:
        novo["cliente_servico"] = cs

    for chave in ("pop", "prospecto"):
        orig = item.get(chave)
        if isinstance(orig, dict):
            nd = _so(orig, ("id_pop", "id_prospecto", "nome", "nome_razaosocial", "endereco_numero_completo"))
            if "endereco_numero" in orig:
                nd["endereco_numero"] = _enxugar_endereco(orig.get("endereco_numero"))
            novo[chave] = nd
        elif chave in item:
            novo[chave] = orig

    atend = item.get("atendimento")
    if isinstance(atend, dict):
        novo["atendimento"] = _so(atend, (
            "id_atendimento", "protocolo", "data_fechamento_br", "data_fechamento_timestamp", "destino_atendimento",
        ))
    elif "atendimento" in item:
        novo["atendimento"] = atend
    return novo


def como_int(valor):
    if isinstance(valor, bool):
        return None
    if isinstance(valor, int):
        return valor
    if isinstance(valor, str) and valor.strip().isdigit():
        return int(valor.strip())
    return None


def carregar_env_simples():
    caminho_env = os.path.join(PASTA_BASE, ".env")
    if os.path.exists(caminho_env):
        try:
            with open(caminho_env, "r", encoding="utf-8") as f:
                for linha in f:
                    linha = linha.strip()
                    if not linha or linha.startswith("#") or "=" not in linha:
                        continue
                    chave, valor = linha.split("=", 1)
                    os.environ.setdefault(chave.strip(), valor.strip().strip('"').strip("'"))
        except Exception:
            pass


def abrir_navegador(p, headless=True):
    args = ["--disable-blink-features=AutomationControlled"]
    if sys.platform.startswith("linux"):
        # Linux Mint / servidor sem GPU: sem sandbox de usuário e sem depender
        # do /dev/shm pequeno (o Chromium trava ao carregar listas grandes).
        args += ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]

    opcoes = {
        "user_data_dir": PASTA_SESSAO,
        "headless": headless,
        "viewport": {"width": 1600, "height": 950},
        "ignore_https_errors": True,
        "args": args,
    }

    # Ordem de preferência: Chromium do Playwright, depois Google Chrome
    # (canal ou binário do sistema). Edge só fora do Linux.
    tentativas = [{}, {"channel": "chrome"}]
    if sys.platform.startswith("linux"):
        for binario in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
            caminho = shutil.which(binario)
            if caminho:
                tentativas.append({"executable_path": caminho})
    else:
        tentativas.append({"channel": "msedge"})

    erros = []
    for extra in tentativas:
        try:
            return p.chromium.launch_persistent_context(**opcoes, **extra)
        except Exception as erro:
            erros.append(f"{extra or 'chromium-playwright'}: {str(erro).splitlines()[0]}")
    raise RuntimeError(
        "Não foi possível iniciar o Chromium/Chrome. Rode 'playwright install chromium'. Tentativas: "
        + " | ".join(erros)
    )


def clicar_botao_login(page, campo_referencia):
    botoes = page.locator(
        "button[type='submit']:visible, input[type='submit']:visible, "
        "button:has-text('Entrar'):visible, button:has-text('Continuar'):visible, "
        "button:has-text('Próximo'):visible, button:has-text('Avançar'):visible, "
        "button:has-text('Acessar'):visible, button:has-text('Login'):visible"
    )
    if botoes.count() > 0:
        botoes.first.click()
    else:
        campo_referencia.press("Enter")


def encontrar_listas_de_dicts(obj, caminho=(), nivel=0):
    encontrados = []
    if nivel > 5:
        return encontrados
    if isinstance(obj, list):
        if obj and isinstance(obj[0], dict):
            encontrados.append((caminho, obj))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            encontrados.extend(encontrar_listas_de_dicts(v, caminho + (k,), nivel + 1))
    return encontrados


def encontrar_lista_vazia_os(obj):
    if not isinstance(obj, dict):
        return None
    for ch_raiz in ("ordens_servico", "ordem_servico", "data"):
        sub = obj.get(ch_raiz)
        if isinstance(sub, list):
            return (ch_raiz,)
        if isinstance(sub, dict):
            for ch_sub in ("data", "ordens_servico", "itens", "items"):
                if isinstance(sub.get(ch_sub), list):
                    return (ch_raiz, ch_sub)
    return None


def extrair_paginador(payload, caminho_lista=None):
    info = {
        "total": None,
        "per_page": None,
        "current_page": None,
        "last_page": None,
        "next_page_url": None,
        "tem_chave_next": False,
    }
    if not isinstance(payload, dict):
        return info

    candidatos = []
    if caminho_lista and len(caminho_lista) >= 2:
        atual = payload
        for ch in caminho_lista[:-1]:
            if isinstance(atual, dict) and ch in atual:
                atual = atual[ch]
            else:
                atual = None
                break
        if isinstance(atual, dict):
            candidatos.append(atual)

    candidatos.append(payload)
    for v in payload.values():
        if isinstance(v, dict):
            candidatos.append(v)
            for sv in v.values():
                if isinstance(sv, dict):
                    candidatos.append(sv)

    for d in candidatos:
        for k in ("total", "total_registros", "total_itens", "recordsTotal"):
            val = como_int(d.get(k))
            if info["total"] is None and val is not None:
                info["total"] = val
        for k in ("per_page", "itens_por_pagina", "limit", "pageSize"):
            val = como_int(d.get(k))
            if info["per_page"] is None and val is not None:
                info["per_page"] = val
        for k in ("current_page", "pagina_atual", "pagina", "page"):
            val = como_int(d.get(k))
            if info["current_page"] is None and val is not None:
                info["current_page"] = val
        for k in ("last_page", "ultima_pagina", "total_paginas", "totalPages"):
            val = como_int(d.get(k))
            if info["last_page"] is None and val is not None:
                info["last_page"] = val
        if "next_page_url" in d and not info["tem_chave_next"]:
            info["tem_chave_next"] = True
            info["next_page_url"] = d.get("next_page_url")

    return info


def avaliar_resposta_os(url, payload):
    caminho_url = urlsplit(url).path.lower()
    eh_rota_os = "/ordem_servico/consultar/paginado" in caminho_url

    candidatos = encontrar_listas_de_dicts(payload)
    if not candidatos:
        if eh_rota_os:
            caminho_vazio = encontrar_lista_vazia_os(payload)
            if caminho_vazio is not None:
                return 100, caminho_vazio, []
        return -1, None, []

    melhor_nota = -1
    melhor_caminho = None
    melhor_lista = []

    for caminho, lista in candidatos:
        amostra = lista[0]
        chaves = {str(k).lower() for k in amostra.keys()}
        partes_caminho = {str(p).lower() for p in caminho}
        nota = 0

        if eh_rota_os:
            nota += 100
        if partes_caminho & {"ordens_servico", "ordem_servico", "ordensservico"}:
            nota += 60
        if "id_ordem_servico" in chaves or "numero_ordem_servico" in chaves:
            nota += 50
        if ("numero" in chaves or "protocolo" in chaves) and ("data_cadastro" in chaves or "status" in chaves):
            nota += 25

        termos_auxiliares = ("tipo_ordem_servico", "motivo", "permiss", "notifica", "menu", "configuracao")
        if any(t in caminho_url for t in termos_auxiliares) and "/ordem_servico/consultar" not in caminho_url:
            nota -= 80

        if nota > melhor_nota:
            melhor_nota = nota
            melhor_caminho = caminho
            melhor_lista = lista

    return melhor_nota, melhor_caminho, melhor_lista


def extrair_lista_da_resposta(dados_json, caminho_preferido):
    if caminho_preferido:
        atual = dados_json
        for ch in caminho_preferido:
            if isinstance(atual, dict) and ch in atual:
                atual = atual[ch]
            else:
                atual = None
                break
        if isinstance(atual, list):
            return atual
    _, _, lista = avaliar_resposta_os("", dados_json)
    return lista or []


def extrair_codigos_identificadores(obj_ou_plano):
    num_os = str(obj_ou_plano.get("numero_ordem_servico") or obj_ou_plano.get("numero_os") or "").strip()
    id_os = str(obj_ou_plano.get("id_ordem_servico") or obj_ou_plano.get("id") or "").strip()
    codigo_principal = num_os or id_os
    return codigo_principal, id_os, num_os


def chave_unica_os(item):
    cod, _, _ = extrair_codigos_identificadores(item)
    if cod:
        return cod
    return json.dumps(item, sort_keys=True, ensure_ascii=False)


# ================= AUTOMAÇÃO DO PAINEL DE FILTROS (CLIQUES REAIS + ANGULARJS + PAYLOAD) =================

def abrir_painel_filtros(page):
    """Abre a gaveta lateral 'Filtros' usando clique real de mouse do Playwright."""
    ja_aberto = page.evaluate(r"""() => {
        const sidenavs = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'));
        return sidenavs.some(s => {
            const r = s.getBoundingClientRect();
            return !s.classList.contains('md-closed') && r.width > 40 && /FILTRAR/i.test(s.innerText || '');
        });
    }""")
    if ja_aberto:
        return True

    marcou_botao = page.evaluate(r"""() => {
        document.querySelectorAll('[data-robo-btn-filtro]').forEach(el => el.removeAttribute('data-robo-btn-filtro'));
        const visivel = (el) => {
            const r = el.getBoundingClientRect();
            const st = window.getComputedStyle(el);
            return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
        };

        const botoes = Array.from(document.querySelectorAll('button, a[role="button"]')).filter(visivel);

        for (const btn of botoes) {
            const ariaBtn = (btn.getAttribute('aria-label') || '').trim();
            const icon = btn.querySelector('md-icon, i');
            const ariaIcon = icon ? (icon.getAttribute('aria-label') || '').trim() : '';
            const tooltipId = (btn.getAttribute('md-labeled-by-tooltip') || (icon && icon.getAttribute('md-labeled-by-tooltip')) || '');
            const tooltipEl = tooltipId ? document.getElementById(tooltipId) : btn.querySelector('md-tooltip');
            const txtTooltip = tooltipEl ? (tooltipEl.innerText || tooltipEl.textContent || '').trim() : '';

            if (/^filtros?$/i.test(ariaBtn) || /^filtros?$/i.test(ariaIcon) || /^filtros?$/i.test(txtTooltip)) {
                btn.setAttribute('data-robo-btn-filtro', '1');
                return true;
            }
        }

        for (const btn of botoes) {
            const r = btn.getBoundingClientRect();
            if (r.top > 260) continue;
            const icon = btn.querySelector('md-icon, i, svg');
            const ref = [
                btn.getAttribute('ng-click') || '',
                icon ? (icon.getAttribute('md-font-icon') || '') : '',
                icon ? (icon.className.baseVal || icon.className || '') : ''
            ].join(' ').toLowerCase();

            if ((ref.includes('filter') || ref.includes('filtro') || ref.includes('funnel')) &&
                !ref.includes('remove') && !ref.includes('clear') && !ref.includes('limpar') && !ref.includes('close')) {
                btn.setAttribute('data-robo-btn-filtro', '1');
                return true;
            }
        }

        const fabsTopo = botoes.filter(b => {
            const r = b.getBoundingClientRect();
            return b.classList.contains('md-fab') && r.top >= 40 && r.top <= 250 && r.left > 600;
        }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

        if (fabsTopo.length >= 2) {
            fabsTopo[fabsTopo.length - 2].setAttribute('data-robo-btn-filtro', '1');
            return true;
        }
        return false;
    }""")

    if not marcou_botao:
        return False

    page.locator('[data-robo-btn-filtro="1"]').first.click()

    for _ in range(25):
        aberto = page.evaluate(r"""() => {
            const sidenavs = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'));
            return sidenavs.some(s => {
                const r = s.getBoundingClientRect();
                return !s.classList.contains('md-closed') && r.width > 40 && /FILTRAR/i.test(s.innerText || '');
            });
        }""")
        if aberto:
            page.wait_for_timeout(500)
            return True
        page.wait_for_timeout(250)

    return False


def configurar_tres_status_ui(page):
    """
    Marca exatamente 'pendente', 'aguardando_agendamento' e 'finalizado',
    e garante que 'aguardando_aprovacao' fique DESMARCADO.
    """
    achou_select = page.evaluate(r"""() => {
        document.querySelectorAll('[data-robo-status-select]').forEach(el => el.removeAttribute('data-robo-status-select'));

        const sidenav = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'))
            .find(s => !s.classList.contains('md-closed') && s.getBoundingClientRect().width > 40 && /FILTRAR/i.test(s.innerText || ''));
        const escopo = sidenav || document;

        let alvo = null;

        const optFin = document.querySelector('md-option[value="finalizado"]');
        if (optFin) {
            const selDireto = optFin.closest('md-select');
            if (selDireto) {
                alvo = selDireto;
            } else {
                const container = optFin.closest('.md-select-menu-container');
                if (container && container.id) {
                    alvo = escopo.querySelector(`md-select[aria-owns="${container.id}"]`) ||
                           document.querySelector(`md-select[aria-owns="${container.id}"]`);
                }
            }
        }

        if (!alvo) {
            const selects = Array.from(escopo.querySelectorAll('md-select'));
            for (const sel of selects) {
                let modelVal = null;
                try {
                    if (window.angular) {
                        const ngm = window.angular.element(sel).controller('ngModel');
                        modelVal = ngm ? ngm.$modelValue : null;
                    }
                } catch (e) {}

                const temPendenteModel = Array.isArray(modelVal) && modelVal.some(x => String(x).toLowerCase() === 'pendente');
                const texto = (sel.innerText || '').toLowerCase();
                if (temPendenteModel || texto.includes('pendente') || texto.includes('aguardando agendamento')) {
                    alvo = sel;
                    break;
                }
            }
        }

        if (!alvo) return false;
        alvo.setAttribute('data-robo-status-select', '1');
        return true;
    }""")

    if not achou_select:
        return False, "md-select de Status não localizado no painel"

    loc_select = page.locator('md-select[data-robo-status-select="1"]').first
    loc_select.scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    loc_select.click()

    menu_ativo = page.locator('.md-select-menu-container.md-active')
    abriu_menu = False
    for _ in range(15):
        if menu_ativo.count() > 0 and menu_ativo.first.is_visible():
            abriu_menu = True
            break
        page.wait_for_timeout(200)

    if not abriu_menu:
        loc_select.focus()
        page.keyboard.press("Space")
        for _ in range(12):
            if menu_ativo.count() > 0 and menu_ativo.first.is_visible():
                abriu_menu = True
                break
            page.wait_for_timeout(200)

    marcados_via_clique = []
    if abriu_menu:
        page.wait_for_timeout(250)

        # 1. Marca os 3 status permitidos
        for st_val in STATUS_PERMITIDOS:
            opt_loc = page.locator(f'.md-select-menu-container.md-active md-option[value="{st_val}"]').first
            if opt_loc.count() > 0:
                aria_sel = (opt_loc.get_attribute("aria-selected") or "").lower()
                if aria_sel != "true":
                    opt_loc.scroll_into_view_if_needed()
                    opt_loc.click()
                    page.wait_for_timeout(200)
                if (opt_loc.get_attribute("aria-selected") or "").lower() == "true":
                    marcados_via_clique.append(st_val)

        # 2. Desmarca aguardando_aprovacao caso venha selecionado por padrão
        for st_rem in STATUS_DESMARCAR:
            opt_rem = page.locator(f'.md-select-menu-container.md-active md-option[value="{st_rem}"]').first
            if opt_rem.count() > 0:
                aria_sel = (opt_rem.get_attribute("aria-selected") or "").lower()
                if aria_sel == "true":
                    opt_rem.scroll_into_view_if_needed()
                    opt_rem.click()
                    page.wait_for_timeout(200)

        page.keyboard.press("Escape")
        for _ in range(15):
            if menu_ativo.count() == 0 or not menu_ativo.first.is_visible():
                break
            page.wait_for_timeout(150)

        backdrop = page.locator("md-backdrop.md-select-backdrop")
        if backdrop.count() > 0 and backdrop.first.is_visible():
            backdrop.first.click(force=True)
            page.wait_for_timeout(200)

    # Sincroniza exatamente os 3 status no ngModel do AngularJS
    confirmacao_ng = page.evaluate(
        r"""(statusExatos) => {
            const sel = document.querySelector('md-select[data-robo-status-select="1"]');
            if (!sel || !window.angular) return { ok: false, model: null };

            const ngModel = window.angular.element(sel).controller('ngModel');
            const scope = window.angular.element(sel).scope();
            if (!ngModel) return { ok: false, model: null };

            const atual = Array.isArray(ngModel.$modelValue) ? ngModel.$modelValue : [];
            const precisaAjustar = (
                atual.length !== statusExatos.length ||
                statusExatos.some(st => !atual.includes(st))
            );

            if (precisaAjustar) {
                const novoArray = [...statusExatos];
                const aplicar = () => {
                    ngModel.$setViewValue(novoArray);
                    ngModel.$render();
                };
                if (scope && !scope.$$phase) {
                    scope.$apply(aplicar);
                } else {
                    aplicar();
                }
            }

            return {
                ok: true,
                model: ngModel.$modelValue
            };
        }""",
        list(STATUS_PERMITIDOS),
    )

    lista_final = confirmacao_ng.get("model") or marcados_via_clique
    ok_exato = set(lista_final or []) == set(STATUS_PERMITIDOS)
    return ok_exato, f"{lista_final}"


def preencher_datas_e_conferir_painel_ui(page, dt_hoje, dt_amanha):
    hoje_br = dt_hoje.strftime("%d/%m/%Y")
    amanha_br = dt_amanha.strftime("%d/%m/%Y")

    qtd_marcados = page.evaluate(r"""() => {
        document.querySelectorAll('[data-robo-dt]').forEach(el => el.removeAttribute('data-robo-dt'));

        const sidenav = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'))
            .find(s => !s.classList.contains('md-closed') && s.getBoundingClientRect().width > 40 && /FILTRAR/i.test(s.innerText || ''));
        if (!sidenav) return 0;

        sidenav.scrollTop = 0;

        let inputsData = Array.from(sidenav.querySelectorAll('input.md-datepicker-input'));
        if (inputsData.length < 2) {
            const btnFiltrar = Array.from(sidenav.querySelectorAll('button'))
                .find(b => /FILTRAR/i.test((b.innerText || '').trim()));
            const limiteY = btnFiltrar ? btnFiltrar.getBoundingClientRect().top + 10 : sidenav.getBoundingClientRect().bottom;
            inputsData = Array.from(sidenav.querySelectorAll('input'))
                .filter(inp => {
                    const r = inp.getBoundingClientRect();
                    return r.width > 30 && r.height > 10 && r.top < limiteY;
                });
        }

        inputsData.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);

        if (inputsData.length >= 2) {
            inputsData[0].setAttribute('data-robo-dt', 'inicio');
            inputsData[1].setAttribute('data-robo-dt', 'fim');
            return 2;
        }
        return inputsData.length;
    }""")

    if qtd_marcados < 2:
        return False, f"Apenas {qtd_marcados} campo(s) de data localizado(s)", {}

    for tag, texto_br, obj_dt in (("inicio", hoje_br, dt_hoje), ("fim", amanha_br, dt_amanha)):
        loc = page.locator(f'input[data-robo-dt="{tag}"]').first
        loc.scroll_into_view_if_needed()
        loc.click(force=True)
        page.wait_for_timeout(120)
        page.keyboard.press("Control+A")
        page.keyboard.press("Backspace")
        page.keyboard.type(texto_br, delay=35)
        page.keyboard.press("Tab")
        page.wait_for_timeout(250)

        page.evaluate(
            r"""({ tag, ano, mes, dia, textoBr }) => {
                const inp = document.querySelector(`input[data-robo-dt="${tag}"]`);
                if (!inp) return;
                if ((inp.value || '').trim() !== textoBr) {
                    inp.value = textoBr;
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    inp.dispatchEvent(new Event('change', { bubbles: true }));
                    inp.dispatchEvent(new Event('blur', { bubbles: true }));
                }
                if (window.angular) {
                    const dp = inp.closest('md-datepicker') || inp;
                    const ngModel = window.angular.element(dp).controller('ngModel');
                    if (ngModel) {
                        const val = ngModel.$modelValue;
                        const dataValida = (val instanceof Date) && !isNaN(val.getTime()) &&
                            val.getFullYear() === ano && (val.getMonth() + 1) === mes && val.getDate() === dia;
                        if (!dataValida) {
                            const novaData = new Date(ano, mes - 1, dia, 12, 0, 0, 0);
                            ngModel.$setViewValue(novaData);
                            ngModel.$render();
                        }
                    }
                    const dpCtrl = window.angular.element(dp).controller('mdDatepicker');
                    if (dpCtrl && dpCtrl.isCalendarOpen && typeof dpCtrl.closeCalendarPane === 'function') {
                        dpCtrl.closeCalendarPane();
                    }
                }
            }""",
            {"tag": tag, "ano": obj_dt.year, "mes": obj_dt.month, "dia": obj_dt.day, "textoBr": texto_br},
        )

    resumo_painel = page.evaluate(r"""() => {
        const sidenav = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'))
            .find(s => !s.classList.contains('md-closed') && s.getBoundingClientRect().width > 40 && /FILTRAR/i.test(s.innerText || ''));
        if (!sidenav) return {};
        const info = {};
        const containers = Array.from(sidenav.querySelectorAll('md-input-container'));
        for (const c of containers) {
            const lbl = c.querySelector('label');
            const sel = c.querySelector('md-select');
            if (lbl && sel) {
                const k = (lbl.innerText || '').trim();
                const v = (sel.innerText || '').replace(/\s+/g, ' ').trim();
                if (k) info[k] = v;
            }
        }
        return info;
    }""")

    return True, f"{hoje_br} até {amanha_br}", resumo_painel


def clicar_botao_filtrar_painel(page):
    marcou = page.evaluate(r"""() => {
        document.querySelectorAll('[data-robo-btn-aplicar]').forEach(el => el.removeAttribute('data-robo-btn-aplicar'));
        const sidenav = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'))
            .find(s => !s.classList.contains('md-closed') && s.getBoundingClientRect().width > 40 && /FILTRAR/i.test(s.innerText || ''));
        const escopo = sidenav || document;

        const btn = Array.from(escopo.querySelectorAll('button, a[role="button"]'))
            .find(b => /FILTRAR/i.test((b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim()));
        if (btn) {
            btn.setAttribute('data-robo-btn-aplicar', '1');
            return true;
        }
        return false;
    }""")
    if not marcou:
        return False

    loc_btn = page.locator('[data-robo-btn-aplicar="1"]').first
    loc_btn.scroll_into_view_if_needed()
    loc_btn.click()
    return True


# Filtros que a sessão salva pode ter deixado marcados (regional, unidade,
# técnico, cidade...). Qualquer um deles faria a API devolver só um pedaço da
# operação; o ISP precisa de TODAS as regionais e estados.
RE_CHAVE_FILTRO_RESIDUAL = re.compile(
    r"^(id_)?(regional|regionais|unidade|unidades|tecnico|tecnicos|usuario_tecnico|usuarios_tecnicos|"
    r"equipe|equipes|grupo_tecnico|grupos_tecnicos|pop|pops|cidade|cidades|estado|estados|uf|ufs)(\[\])?$",
    re.IGNORECASE,
)


def limpar_filtros_residuais_dict(d, removidos):
    """Zera (lista vazia / None) filtros de regional, unidade, técnico etc. num body JSON."""
    for k, v in list(d.items()):
        if RE_CHAVE_FILTRO_RESIDUAL.match(str(k)):
            if isinstance(v, list) and v:
                d[k] = []
                removidos.append(f"{k}={v}")
            elif not isinstance(v, (list, dict)) and v not in (None, "", 0, False):
                d[k] = None
                removidos.append(f"{k}={v}")
        elif isinstance(v, dict):
            limpar_filtros_residuais_dict(v, removidos)
    return removidos


def limpar_filtros_residuais_url(url):
    """Remove da query string filtros de regional/unidade/técnico/cidade."""
    partes = urlsplit(url)
    pares = parse_qsl(partes.query, keep_blank_values=True)
    mantidos = [(k, v) for k, v in pares if not (RE_CHAVE_FILTRO_RESIDUAL.match(k) and v)]
    removidos = [f"{k}={v}" for k, v in pares if RE_CHAVE_FILTRO_RESIDUAL.match(k) and v]
    if not removidos:
        return url, []
    nova_query = urlencode(mantidos, doseq=True, safe="[],:")
    return urlunsplit((partes.scheme, partes.netloc, partes.path, nova_query, partes.fragment)), removidos


def limpar_filtros_residuais_ui(page):
    """
    No painel lateral (md-sidenav), esvazia selects/autocompletes de Regional,
    Unidade, Técnico, Equipe, Cidade, Estado e POP que a sessão salva tenha
    deixado preenchidos. Melhor esforço: o payload é limpo de novo antes de
    cada chamada à API.
    """
    try:
        return page.evaluate(r"""() => {
            const rotulo = /regional|unidade|t[eé]cnico|equipe|cidade|estado|\bpop\b/i;
            const sidenav = Array.from(document.querySelectorAll('md-sidenav, [class*="sidenav"]'))
                .find(s => !s.classList.contains('md-closed') && s.getBoundingClientRect().width > 40);
            const escopo = sidenav || document;
            const limpos = [];
            if (!window.angular) return limpos;

            escopo.querySelectorAll('md-select, md-autocomplete, md-chips').forEach(el => {
                const container = el.closest('md-input-container, .md-input-container, div');
                const label = (el.getAttribute('aria-label') || el.getAttribute('md-floating-label') ||
                    el.getAttribute('placeholder') || (container && container.querySelector('label') ?
                    container.querySelector('label').innerText : '') || '').trim();
                if (!rotulo.test(label)) return;
                try {
                    const ngModel = window.angular.element(el).controller('ngModel');
                    const scope = window.angular.element(el).scope();
                    if (!ngModel) return;
                    const atual = ngModel.$modelValue;
                    const vazio = atual === null || atual === undefined || atual === '' ||
                        (Array.isArray(atual) && atual.length === 0);
                    if (vazio) return;
                    const aplicar = () => {
                        ngModel.$setViewValue(Array.isArray(atual) ? [] : null);
                        ngModel.$render();
                    };
                    if (scope && !scope.$$phase) scope.$apply(aplicar); else aplicar();
                    limpos.push(label);
                } catch (e) {}
            });
            return limpos;
        }""")
    except Exception:
        return []


def garantir_filtro_no_post_data(post_data_str, dt_hoje, dt_amanha):
    """
    Garante no JSON enviado à API que apenas os 3 status permitidos
    ('pendente', 'aguardando_agendamento', 'finalizado') estejam presentes,
    removendo 'aguardando_aprovacao'.
    """
    if not post_data_str:
        return post_data_str, False

    try:
        body = json.loads(post_data_str)
    except Exception:
        return post_data_str, False

    if not isinstance(body, dict):
        return post_data_str, False

    alterou = False
    hoje_iso = dt_hoje.strftime("%Y-%m-%d")
    amanha_iso = dt_amanha.strftime("%Y-%m-%d")
    hoje_br = dt_hoje.strftime("%d/%m/%Y")

    chaves_status_possiveis = {"status", "status_os", "status_ordem_servico", "ordem_servico_status"}

    def ajustar_recursivo(d):
        nonlocal alterou
        for k, v in list(d.items()):
            kl = str(k).lower()

            if isinstance(v, list):
                valores_lower = [str(x).strip().lower() for x in v if isinstance(x, str)]
                eh_lista_status_os = (
                    ("pendente" in valores_lower or "aguardando_agendamento" in valores_lower)
                    or (kl in chaves_status_possiveis and all(isinstance(x, str) for x in v))
                )
                if eh_lista_status_os:
                    esperado = list(STATUS_PERMITIDOS)
                    if valores_lower != esperado:
                        d[k] = esperado
                        alterou = True
                else:
                    for item in v:
                        if isinstance(item, dict):
                            ajustar_recursivo(item)

            elif isinstance(v, str) and ("pendente" in v.lower() and ("aguardando" in v.lower() or kl in chaves_status_possiveis)):
                esperado_str = ",".join(STATUS_PERMITIDOS)
                atual_norm = ",".join(p.strip().lower() for p in v.split(",") if p.strip())
                if atual_norm != esperado_str:
                    d[k] = esperado_str
                    alterou = True

            elif isinstance(v, dict):
                ajustar_recursivo(v)

        serial = json.dumps(d, ensure_ascii=False)
        if (hoje_iso not in serial) and (hoje_br not in serial):
            for k_ini, k_fim in (("data_inicio", "data_fim"), ("data_inicial", "data_final"), ("periodo_inicio", "periodo_fim")):
                if k_ini in d and k_fim in d:
                    d[k_ini] = hoje_iso
                    d[k_fim] = amanha_iso
                    alterou = True

    ajustar_recursivo(body)

    removidos = limpar_filtros_residuais_dict(body, [])
    if removidos:
        alterou = True
        print(f"      Filtros residuais removidos do payload (todas as regionais): {', '.join(removidos)}")

    return (json.dumps(body, ensure_ascii=False) if alterou else post_data_str), alterou


# ================= REDE E PAGINAÇÃO TURBO =================

def extrair_header_ci(headers_dict, nome_alvo):
    alvo = nome_alvo.lower()
    for k, v in headers_dict.items():
        if k.lower() == alvo:
            return v
    return None


def limpar_headers_playwright(headers_brutos):
    ignorar = {
        "host", "connection", "content-length", "accept-encoding",
        "keep-alive", "transfer-encoding", "upgrade"
    }
    limpos = {}
    for k, v in headers_brutos.items():
        kl = k.lower()
        if kl.startswith(":") or kl.startswith("sec-") or kl.startswith("x-devtools") or kl in ignorar:
            continue
        limpos[k] = v
    return limpos


def chamar_api_os(context, page, url, metodo, headers_originais, body):
    auth_h = extrair_header_ci(headers_originais, "authorization")
    ct_h = extrair_header_ci(headers_originais, "content-type") or "application/json;charset=UTF-8"
    acc_h = extrair_header_ci(headers_originais, "accept") or "application/json, text/plain, */*"

    extras_same_origin = {}
    for h_extra in ("x-xsrf-token", "x-csrf-token", "x-requested-with"):
        val = extrair_header_ci(headers_originais, h_extra)
        if val:
            extras_same_origin[h_extra] = val

    headers_pw = limpar_headers_playwright(headers_originais)
    ultimo_erro = ""

    for tentativa in range(3):
        try:
            res_browser = page.evaluate(
                r"""async ({ url, method, authHeader, contentType, acceptHeader, extras, body }) => {
                    try {
                        const targetOrigin = new URL(url, window.location.href).origin;
                        const isSameOrigin = targetOrigin === window.location.origin;
                        const headers = {};
                        if (acceptHeader) headers["Accept"] = acceptHeader;
                        if (contentType && method !== "GET" && method !== "HEAD") {
                            headers["Content-Type"] = contentType;
                        }
                        if (authHeader) headers["Authorization"] = authHeader;
                        if (isSameOrigin && extras) {
                            Object.assign(headers, extras);
                        }
                        const opts = {
                            method: method,
                            headers: headers,
                            credentials: isSameOrigin ? "same-origin" : "omit"
                        };
                        if (body !== null && body !== undefined && method !== "GET" && method !== "HEAD") {
                            opts.body = body;
                        }
                        const resp = await fetch(url, opts);
                        const text = await resp.text();
                        let data = null;
                        try { data = JSON.parse(text); } catch (e) {}
                        return { ok: resp.ok, status: resp.status, data: data, via: "browser_fetch", erro: null };
                    } catch (err) {
                        return { ok: false, status: 0, data: null, via: "browser_fetch", erro: String(err) };
                    }
                }""",
                {
                    "url": url,
                    "method": metodo,
                    "authHeader": auth_h,
                    "contentType": ct_h,
                    "acceptHeader": acc_h,
                    "extras": extras_same_origin,
                    "body": body,
                },
            )
            if res_browser["ok"] and res_browser["data"] is not None:
                return res_browser
            if res_browser["status"] == 429:
                time.sleep(2 * (tentativa + 1))
                continue
            ultimo_erro = f"browser_fetch HTTP {res_browser['status']}"
        except Exception as e:
            ultimo_erro = f"browser_fetch exc: {e}"

        try:
            kwargs = {"method": metodo, "headers": headers_pw, "timeout": 35000}
            if body is not None and metodo.upper() not in ("GET", "HEAD"):
                kwargs["data"] = body
            resp_pw = context.request.fetch(url, **kwargs)
            if resp_pw.status == 429:
                time.sleep(2 * (tentativa + 1))
                continue
            if resp_pw.ok:
                return {"ok": True, "status": resp_pw.status, "data": resp_pw.json(), "via": "playwright_request", "erro": None}
            ultimo_erro = f"playwright_request HTTP {resp_pw.status}"
        except Exception as e:
            ultimo_erro = f"playwright_request exc: {e}"

        time.sleep(1)

    return {"ok": False, "status": 0, "data": None, "via": "falha", "erro": ultimo_erro}


def detectar_formato_paginacao(cap_base):
    cfg = {
        "chave_query_pag": "page",
        "inicio_pag": 1,
        "chave_body_pag": None,
        "tem_paginado_na_rota": bool(re.search(r"/paginado/\d+", urlsplit(cap_base["url"]).path)),
    }
    next_url = cap_base["paginador"].get("next_page_url")
    if isinstance(next_url, str) and next_url:
        for k, v in parse_qsl(urlsplit(next_url).query, keep_blank_values=True):
            if v.isdigit() and k.lower() in ("page", "pagina", "p"):
                cfg["chave_query_pag"] = k
                cfg["inicio_pag"] = max(0, int(v) - 1)
                break

    if cap_base["post_data"]:
        try:
            b1 = json.loads(cap_base["post_data"])
            if isinstance(b1, dict):
                for k in ("page", "pagina", "pagina_atual"):
                    if k in b1 and como_int(b1[k]) is not None:
                        cfg["chave_body_pag"] = k
                        cfg["inicio_pag"] = como_int(b1[k])
        except Exception:
            pass
    return cfg


def montar_url_e_body_os(cap_modelo, cfg, numero_pagina, novo_lote=None):
    partes = urlsplit(cap_modelo["url"])
    novo_path = partes.path

    if novo_lote is not None and cfg["tem_paginado_na_rota"]:
        novo_path = re.sub(r"(/paginado/)\d+", rf"\g<1>{novo_lote}", novo_path)

    pares_qs = parse_qsl(partes.query, keep_blank_values=True)
    novos_qs = []
    achou_pag = False

    for k, v in pares_qs:
        if k == cfg["chave_query_pag"]:
            novos_qs.append((k, str(numero_pagina)))
            achou_pag = True
        elif novo_lote is not None and k.lower() in ("per_page", "itens_por_pagina", "limit", "quantidade"):
            novos_qs.append((k, str(novo_lote)))
        else:
            novos_qs.append((k, v))

    if not achou_pag and cfg["chave_query_pag"]:
        novos_qs.append((cfg["chave_query_pag"], str(numero_pagina)))

    nova_query = urlencode(novos_qs, doseq=True, safe="[],:")
    nova_url = urlunsplit((partes.scheme, partes.netloc, novo_path, nova_query, partes.fragment))

    novo_body = cap_modelo["post_data"]
    if novo_body and cfg["chave_body_pag"]:
        try:
            obj_b = json.loads(novo_body)
            if isinstance(obj_b, dict):
                obj_b[cfg["chave_body_pag"]] = numero_pagina
                novo_body = json.dumps(obj_b)
        except Exception:
            pass

    return nova_url, novo_body


def clicar_proximo_hubsoft_ui(page):
    return page.evaluate(r"""async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        const btn = (
            document.querySelector('hubsoft-hspaginator button[ng-click*="nextPage"]') ||
            document.querySelector('button[ng-click*="vm.nextPage"]') ||
            Array.from(document.querySelectorAll('button')).find(
                b => b.querySelector('md-icon[aria-label="Próximo"], md-icon.icon-chevron-right, [md-font-icon="icon-chevron-right"]')
            )
        );
        if (!btn) return { status: 'nao_encontrado', detalhe: 'Botão nextPage não localizado' };

        for (let tentativa = 0; tentativa < 20; tentativa++) {
            let vm = null;
            try {
                if (window.angular) {
                    const sc = window.angular.element(btn).scope();
                    vm = sc && (sc.vm || (sc.$parent && sc.$parent.vm));
                }
            } catch (e) {}

            if (vm && vm.hsModel) {
                if (vm.hsLoading) {
                    await sleep(200);
                    continue;
                }
                if (vm.hsModel.next_page_url == null) {
                    return { status: 'fim', detalhe: `Última página (${vm.hsModel.current_page}/${vm.hsModel.last_page})` };
                }
            }

            if (!btn.disabled && btn.getAttribute('disabled') === null) {
                btn.click();
                return { status: 'clicou', detalhe: 'Próximo' };
            }
            await sleep(150);
        }
        return { status: 'fim', detalhe: 'Botão Próximo desabilitado' };
    }""")


# ================= SINCRONIZAÇÃO (UPSERT SEM DUPLICAR) E RETENÇÃO DE 2 DIAS =================

def resumir_lista_json(lista):
    if not lista:
        return ""
    if all(not isinstance(x, (dict, list)) for x in lista):
        return ", ".join(str(x).strip() for x in lista if x not in (None, ""))

    partes = []
    chaves_legiveis = ("nome", "name", "nome_razao", "descricao", "titulo", "sigla", "login", "email", "numero")
    for item in lista:
        if isinstance(item, dict):
            texto_item = None
            for ck in chaves_legiveis:
                if item.get(ck) not in (None, "") and not isinstance(item.get(ck), (dict, list)):
                    texto_item = str(item[ck]).strip()
                    break
            if texto_item is None:
                for sub_v in item.values():
                    if isinstance(sub_v, dict):
                        for ck in chaves_legiveis:
                            if sub_v.get(ck) not in (None, "") and not isinstance(sub_v.get(ck), (dict, list)):
                                texto_item = str(sub_v[ck]).strip()
                                break
                    if texto_item:
                        break
            partes.append(texto_item if texto_item else json.dumps(item, ensure_ascii=False))
        else:
            partes.append(str(item))
    return ", ".join(p for p in partes if p)


def achatar_os(obj, prefixo="", nivel=0, saida=None):
    if saida is None:
        saida = {}
    if not isinstance(obj, dict):
        return saida

    for k, v in obj.items():
        nome_col = f"{prefixo}.{k}" if prefixo else str(k)
        if v is None:
            saida[nome_col] = ""
        elif isinstance(v, bool):
            saida[nome_col] = "Sim" if v else "Não"
        elif isinstance(v, (int, float, str)):
            saida[nome_col] = str(v).replace("\r", " ").replace("\n", " ").strip()
        elif isinstance(v, list):
            saida[nome_col] = resumir_lista_json(v).replace("\r", " ").replace("\n", " ").strip()
        elif isinstance(v, dict):
            if nivel < 4:
                achatar_os(v, nome_col, nivel + 1, saida)
            else:
                saida[nome_col] = json.dumps(v, ensure_ascii=False)
    return saida


def eh_status_finalizado(status_str):
    return "finaliz" in str(status_str or "").strip().lower()


def parse_data_flexivel(texto_data, texto_hora=""):
    t = str(texto_data or "").strip()
    if not t or t.lower() in ("none", "null", "nan"):
        return None

    h = str(texto_hora or "").strip()
    if re.match(r"^\d{2}/\d{2}/\d{4}$", t) and re.match(r"^\d{2}:\d{2}(:\d{2})?$", h):
        t = f"{t} {h}"

    formatos = (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%Y-%m-%d",
        "%d/%m/%Y",
    )
    for fmt in formatos:
        try:
            return datetime.strptime(t, fmt)
        except ValueError:
            continue
    return None


def obter_dt_finalizacao(plano, agora):
    if not eh_status_finalizado(plano.get("status", "")):
        return None

    dt_ctrl = parse_data_flexivel(plano.get("_controle_data_finalizacao"), "")
    if dt_ctrl is not None:
        return dt_ctrl

    dt_exec = None
    candidatos = [
        (plano.get("data_termino_executado"), ""),
        (plano.get("data_termino_executado_br"), plano.get("hora_termino_executado", "")),
        (plano.get("atendimento.data_fechamento_br"), ""),
    ]
    for dt_str, hr_str in candidatos:
        dt_exec = parse_data_flexivel(dt_str, hr_str)
        if dt_exec is not None:
            break

    if dt_exec is None:
        ts_raw = str(plano.get("data_termino_executado_timestamp") or plano.get("atendimento.data_fechamento_timestamp") or "").strip()
        if ts_raw.isdigit():
            ts_val = int(ts_raw)
            if ts_val > 10**11:
                ts_val = ts_val / 1000.0
            if ts_val > 0:
                try:
                    dt_exec = datetime.fromtimestamp(ts_val)
                except Exception:
                    pass

    dt_prog = parse_data_flexivel(plano.get("data_inicio_programado"), "") or parse_data_flexivel(
        plano.get("data_inicio_programado_br"), ""
    )

    if dt_exec and dt_prog:
        return max(dt_exec, dt_prog)
    return dt_exec or dt_prog or agora


def ler_json_os(caminho):
    """Lê a base de OS. O arquivo é gravado com uma OS por linha, então dá
    para ler aos poucos, sem carregar o texto inteiro de uma vez. Arquivos no
    formato antigo (indentado) caem no json.load normal."""
    with open(caminho, "r", encoding="utf-8") as f:
        primeira = f.readline()
        if primeira.strip() == "[":
            lista = []
            try:
                for linha in f:
                    linha = linha.strip()
                    if not linha or linha == "]":
                        continue
                    if linha.endswith(","):
                        linha = linha[:-1]
                    lista.append(json.loads(linha))
                return lista
            except ValueError:
                lista = None
        f.seek(0)
        dados = json.load(f)
    return dados if isinstance(dados, list) else dados.get("ordens_servico", [])


def carregar_base_existente():
    banco = {}
    mapa_id = {}
    mapa_num = {}
    ordem_colunas = []
    colunas_set = set()

    def registrar_colunas(d_plano):
        for k in d_plano.keys():
            if k not in colunas_set:
                colunas_set.add(k)
                ordem_colunas.append(k)

    if os.path.exists(ARQUIVO_JSON):
        try:
            lista_json = ler_json_os(ARQUIVO_JSON)
            if isinstance(lista_json, list):
                for item in lista_json:
                    if not isinstance(item, dict):
                        continue
                    item = enxugar_os(item)
                    plano = achatar_os(item)
                    cod, id_os, num_os = extrair_codigos_identificadores(plano)
                    if not cod:
                        continue
                    banco[cod] = {"bruto": item, "plano": plano}
                    if id_os:
                        mapa_id[id_os] = cod
                    if num_os:
                        mapa_num[num_os] = cod
                    registrar_colunas(plano)
            del lista_json
        except Exception as e:
            print(f"Aviso ao ler JSON existente ({ARQUIVO_JSON}): {e}")

    return banco, mapa_id, mapa_num, ordem_colunas


def houve_alteracao_relevante(plano_antigo, plano_novo):
    chaves = set(plano_antigo.keys()) | set(plano_novo.keys())
    for ch in chaves:
        if ch in CAMPOS_VOLATEIS or ch.startswith("_controle_"):
            continue
        if str(plano_antigo.get(ch, "")).strip() != str(plano_novo.get(ch, "")).strip():
            return True
    return False


def sincronizar_e_limpar_base(novas_os_brutas, agora=None, inicio_consulta=None):
    if agora is None:
        agora = datetime.now()
    agora_str = agora.strftime("%Y-%m-%d %H:%M:%S")
    limite_retencao = timedelta(days=DIAS_RETENCAO_FINALIZADAS)
    limite_sem_verificacao = timedelta(hours=HORAS_SEM_VERIFICACAO)
    status_validos_set = {s.lower() for s in STATUS_PERMITIDOS}

    banco, mapa_id, mapa_num, ordem_colunas = carregar_base_existente()
    colunas_set = set(ordem_colunas)
    qtd_antes = len(banco)

    stats = {
        "antes": qtd_antes,
        "recebidas_api": len(novas_os_brutas),
        "novas": 0,
        "alteradas": 0,
        "sem_alteracao": 0,
        "ignoradas_ja_expiradas": 0,
        "excluidas_pos_2_dias": 0,
        "excluidas_status_ignorado": 0,
        "excluidas_sem_verificacao": 0,
        "excluidas_fora_da_consulta": 0,
        "finalizadas_mantidas": 0,
        "total_final": 0,
        "por_status": {},
    }

    for os_bruta in novas_os_brutas:
        if not isinstance(os_bruta, dict):
            continue

        os_copia = dict(os_bruta)
        plano_novo = achatar_os(os_copia)
        cod, id_os, num_os = extrair_codigos_identificadores(plano_novo)
        if not cod:
            continue

        status_atual = str(plano_novo.get("status", "")).strip().lower()
        chave_alvo = (
            (num_os and mapa_num.get(num_os))
            or (id_os and mapa_id.get(id_os))
            or (cod if cod in banco else None)
        )

        # Ignora/remove qualquer status fora dos 3 permitidos (ex: aguardando_aprovacao)
        if status_atual and status_atual not in status_validos_set:
            if chave_alvo is not None and chave_alvo in banco:
                del banco[chave_alvo]
                stats["excluidas_status_ignorado"] += 1
            continue

        if chave_alvo is not None:
            antigo_plano = banco[chave_alvo]["plano"]
            primeira_coleta = antigo_plano.get("_controle_primeira_coleta") or agora_str
            ultima_alt_antiga = antigo_plano.get("_controle_ultima_alteracao") or agora_str
            dt_fin_ctrl_antiga = antigo_plano.get("_controle_data_finalizacao") or ""
        else:
            antigo_plano = None
            primeira_coleta = agora_str
            ultima_alt_antiga = agora_str
            dt_fin_ctrl_antiga = ""

        if eh_status_finalizado(status_atual):
            if dt_fin_ctrl_antiga:
                plano_novo["_controle_data_finalizacao"] = dt_fin_ctrl_antiga
            dt_fim = obter_dt_finalizacao(plano_novo, agora)
            dt_fin_str = dt_fim.strftime("%Y-%m-%d %H:%M:%S") if dt_fim else agora_str

            if dt_fim and (agora - dt_fim) > limite_retencao:
                if chave_alvo is not None and chave_alvo in banco:
                    del banco[chave_alvo]
                    stats["excluidas_pos_2_dias"] += 1
                else:
                    stats["ignoradas_ja_expiradas"] += 1
                continue
        else:
            dt_fin_str = ""

        if antigo_plano is None:
            ultima_alteracao = agora_str
            stats["novas"] += 1
            chave_final = cod
        else:
            if houve_alteracao_relevante(antigo_plano, plano_novo):
                ultima_alteracao = agora_str
                stats["alteradas"] += 1
            else:
                ultima_alteracao = ultima_alt_antiga
                stats["sem_alteracao"] += 1
            chave_final = chave_alvo

        for destino in (os_copia, plano_novo):
            destino["_controle_primeira_coleta"] = primeira_coleta
            destino["_controle_ultima_alteracao"] = ultima_alteracao
            destino["_controle_ultima_verificacao"] = agora_str
            destino["_controle_data_finalizacao"] = dt_fin_str

        banco[chave_final] = {"bruto": os_copia, "plano": plano_novo}
        if id_os:
            mapa_id[id_os] = chave_final
        if num_os:
            mapa_num[num_os] = chave_final

        for col in plano_novo.keys():
            if col not in colunas_set:
                colunas_set.add(col)
                ordem_colunas.append(col)

    chaves_para_excluir = []
    chaves_status_proibido = []
    chaves_sem_verificacao = []
    chaves_fora_da_consulta = []

    for chave, registro in banco.items():
        plano = registro["plano"]
        st_reg = str(plano.get("status", "")).strip().lower()

        if st_reg and st_reg not in status_validos_set:
            chaves_status_proibido.append(chave)
            continue

        # Pendentes (carga) e aguardando agendamento (reagendadas) ficam no JSON
        # enquanto a API continuar devolvendo. Só sai o que não aparece na
        # consulta há mais de 48h — sem verificação recente o dado está velho.
        dt_verif = parse_data_flexivel(plano.get("_controle_ultima_verificacao"), "")
        if dt_verif is not None and (agora - dt_verif) > limite_sem_verificacao:
            chaves_sem_verificacao.append(chave)
            continue

        # Coleta completa (inicio_consulta informado) e a OS aberta não voltou,
        # mesmo com a data que tinha ainda dentro do período consultado: foi
        # mexida no Hubsoft (ex.: reagendada para depois de DIAS_DEPOIS,
        # cancelada, mudou de status). A cópia antiga não vale mais: sai já,
        # senão o ISP a mostra na data velha por até 48h. As que só ficaram
        # antes do início do período (o período anda à meia-noite) seguem a
        # regra das 48h.
        if (
            inicio_consulta is not None
            and not eh_status_finalizado(st_reg)
            and plano.get("_controle_ultima_verificacao") != agora_str
        ):
            # Só sai depois de faltar em 2 coletas completas seguidas: uma OS
            # pulada só porque a lista andou durante a paginação volta na
            # coleta seguinte. (Um limite de tempo de 15 min era menor que um
            # ciclo de ~16 min e apagava a OS na primeira falta.) Quando a OS
            # volta, o registro é trocado pelo novo e o contador zera.
            dt_prog = parse_data_flexivel(plano.get("data_inicio_programado"), "")
            if dt_prog is not None and dt_prog.date() >= inicio_consulta and dt_verif is not None:
                faltas = int(plano.get("_controle_faltas_consulta") or 0) + 1
                if faltas >= 2:
                    chaves_fora_da_consulta.append(chave)
                    continue
                plano["_controle_faltas_consulta"] = faltas
                if isinstance(registro["bruto"], dict):
                    registro["bruto"]["_controle_faltas_consulta"] = faltas
                stats["faltaram_uma_vez"] = stats.get("faltaram_uma_vez", 0) + 1

        if eh_status_finalizado(st_reg):
            dt_fim = obter_dt_finalizacao(plano, agora)
            if dt_fim is not None:
                dt_str = dt_fim.strftime("%Y-%m-%d %H:%M:%S")
                if not plano.get("_controle_data_finalizacao"):
                    plano["_controle_data_finalizacao"] = dt_str
                    if isinstance(registro["bruto"], dict):
                        registro["bruto"]["_controle_data_finalizacao"] = dt_str

                if (agora - dt_fim) > limite_retencao:
                    chaves_para_excluir.append(chave)
                else:
                    stats["finalizadas_mantidas"] += 1

    for chave in chaves_status_proibido:
        del banco[chave]
        stats["excluidas_status_ignorado"] += 1

    for chave in chaves_para_excluir:
        del banco[chave]
        stats["excluidas_pos_2_dias"] += 1

    for chave in chaves_sem_verificacao:
        del banco[chave]
        stats["excluidas_sem_verificacao"] += 1

    for chave in chaves_fora_da_consulta:
        del banco[chave]
        stats["excluidas_fora_da_consulta"] += 1

    for c_ctrl in (
        "_controle_primeira_coleta",
        "_controle_ultima_alteracao",
        "_controle_ultima_verificacao",
        "_controle_data_finalizacao",
    ):
        if c_ctrl not in colunas_set:
            colunas_set.add(c_ctrl)
            ordem_colunas.append(c_ctrl)

    contagem_status = Counter(reg["plano"].get("status", "sem_status") for reg in banco.values())
    stats["por_status"] = dict(contagem_status)
    stats["total_final"] = len(banco)
    return banco, ordem_colunas, stats


def salvar_arquivo_json(banco):
    # Grava só o JSON, que é o que o ISP lê (o CSV deixou de ser gerado).
    lista_bruta = [reg["bruto"] for reg in banco.values()]

    tmp_json = ARQUIVO_JSON + ".tmp"
    # Uma OS por linha, sem indentação: arquivo ~3x menor e gravado aos poucos
    # (json.dump com indent=2 deixava o arquivo com 300+ MB).
    with open(tmp_json, "w", encoding="utf-8") as f_json:
        f_json.write("[\n")
        for i, registro in enumerate(lista_bruta):
            if i:
                f_json.write(",\n")
            f_json.write(json.dumps(registro, ensure_ascii=False, separators=(",", ":")))
        f_json.write("\n]\n")
    os.replace(tmp_json, ARQUIVO_JSON)


# ================= EXECUÇÃO DO CICLO =================

def executar_ciclo_coleta(usuario="", senha="", headless_padrao=True):
    agora_inicio = datetime.now()
    # Período consultado: de DIAS_ANTES antes de hoje até DIAS_DEPOIS depois.
    # (Os nomes dt_hoje/dt_amanha ficaram por compatibilidade: são início e fim.)
    dt_hoje = agora_inicio.date() - timedelta(days=DIAS_ANTES)
    dt_amanha = agora_inicio.date() + timedelta(days=DIAS_DEPOIS)

    print("\n" + "=" * 95)
    print(
        f"[{agora_inicio.strftime('%d/%m/%Y %H:%M:%S')}] INICIANDO CICLO | "
        f"Datas: {dt_hoje.strftime('%d/%m/%Y')} até {dt_amanha.strftime('%d/%m/%Y')} | "
        f"Status: {list(STATUS_PERMITIDOS)}"
    )
    print("=" * 95)

    capturas_os = []
    total_esperado = None
    registros_ciclo = []
    ids_ciclo = set()

    def adicionar_lote_ciclo(lista):
        novos = 0
        for item in lista:
            cid = chave_unica_os(item)
            if cid not in ids_ciclo:
                ids_ciclo.add(cid)
                registros_ciclo.append(enxugar_os(item))
                novos += 1
        return novos

    with sync_playwright() as p:
        context = abrir_navegador(p, headless=headless_padrao)
        page = context.pages[0] if context.pages else context.new_page()

        def interceptar_resposta(response):
            try:
                ct = response.headers.get("content-type", "").lower()
                if response.status == 200 and "json" in ct:
                    dados = response.json()
                    nota, caminho, lista = avaliar_resposta_os(response.url, dados)
                    if nota >= 45:
                        req = response.request
                        try:
                            post_data = req.post_data
                        except Exception:
                            post_data = None
                        try:
                            headers_completos = req.all_headers()
                        except Exception:
                            headers_completos = dict(req.headers)

                        capturas_os.append({
                            "nota": nota,
                            "url": req.url,
                            "method": req.method,
                            "headers": headers_completos,
                            "post_data": post_data,
                            "payload": dados,
                            "caminho_lista": caminho,
                            "lista": lista,
                            "paginador": extrair_paginador(dados, caminho),
                        })
            except Exception:
                pass

        page.on("response", interceptar_resposta)

        print("1/4 - Acessando Ordens de Serviço em segundo plano (navegador oculto)...")
        page.goto(URL_OS, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(4000)

        campo_usuario = page.locator(
            "input[type='email']:visible, input[type='text']:visible, "
            "input[type='tel']:visible, input:not([type]):visible"
        )
        campo_senha = page.locator("input[type='password']:visible")

        if "login" in page.url.lower() or campo_senha.count() > 0:
            if usuario and senha:
                print("Sessão expirada. Refazendo login automaticamente em segundo plano...")
                if campo_usuario.count() > 0:
                    campo_usuario.first.fill(usuario)
                    if campo_senha.count() == 0:
                        clicar_botao_login(page, campo_usuario.first)
                        for _ in range(10):
                            if campo_senha.count() > 0:
                                break
                            page.wait_for_timeout(1000)
                if campo_senha.count() > 0:
                    campo_senha.first.fill(senha)
                    clicar_botao_login(page, campo_senha.first)
                    page.wait_for_timeout(5000)

                if "/atendimento_os/ordem_servico" not in page.url and "login" not in page.url.lower():
                    capturas_os.clear()
                    page.goto(URL_OS, wait_until="domcontentloaded", timeout=60000)

            if "login" in page.url.lower():
                context.close()
                if headless_padrao:
                    print("Sessão precisa de login manual. Abrindo janela apenas para autenticar...")
                    return executar_ciclo_coleta(usuario=usuario, senha=senha, headless_padrao=False)
                raise RuntimeError("Não foi possível concluir o login no Hubsoft.")

        for _ in range(35):
            if capturas_os:
                page.wait_for_timeout(1200)
                break
            page.wait_for_timeout(1000)

        if not capturas_os:
            page.screenshot(path=ARQUIVO_DEBUG_FILTRO)
            context.close()
            raise RuntimeError(f"Listagem inicial não respondeu. Diagnóstico salvo em: {ARQUIVO_DEBUG_FILTRO}")

        print("2/4 - Configurando painel Filtros (3 Status + Datas Hoje e Amanhã)...")
        abriu_filtro = abrir_painel_filtros(page)
        if not abriu_filtro:
            page.screenshot(path=ARQUIVO_DEBUG_FILTRO)
            print(f"Aviso: Painel lateral de filtros não confirmou abertura visual (ver {ARQUIVO_DEBUG_FILTRO}).")

        ok_status, msg_status = configurar_tres_status_ui(page)
        filtros_ui_limpos = limpar_filtros_residuais_ui(page)
        if filtros_ui_limpos:
            print(f"      Filtros residuais limpos no painel: {', '.join(filtros_ui_limpos)}")
        _, msg_datas, resumo_painel = preencher_datas_e_conferir_painel_ui(page, dt_hoje, dt_amanha)

        print(f"      Datas configuradas: {msg_datas}")
        print(f"      Status selecionados ({'OK' if ok_status else 'AJUSTANDO VIA PAYLOAD'}): {msg_status}")
        if resumo_painel:
            tipo_dt = resumo_painel.get("Tipo de Data", "Data de Início Programado")
            ord_por = resumo_painel.get("Ordenação", "Data de Início Programado")
            seq_ord = resumo_painel.get("Sequência Ordenação", "DESC")
            print(f"      Demais opções do painel: Tipo='{tipo_dt}' | Ordenação='{ord_por}' ({seq_ord})")

        try:
            page.screenshot(path=ARQUIVO_DEBUG_FILTRO)
        except Exception:
            pass

        cap_reserva = capturas_os[-1]
        capturas_os.clear()
        clicou_filtrar = clicar_botao_filtrar_painel(page)

        if clicou_filtrar:
            for _ in range(35):
                if capturas_os:
                    page.wait_for_timeout(800)
                    break
                page.wait_for_timeout(700)

        cap_base = max(capturas_os, key=lambda c: c["nota"]) if capturas_os else cap_reserva

        novo_post, corrigido_via_payload = garantir_filtro_no_post_data(cap_base["post_data"], dt_hoje, dt_amanha)
        nova_url, removidos_url = limpar_filtros_residuais_url(cap_base["url"])
        if removidos_url:
            print(f"      Filtros residuais removidos da URL (todas as regionais): {', '.join(removidos_url)}")
            cap_base["url"] = nova_url
            corrigido_via_payload = True
        if corrigido_via_payload or not capturas_os:
            if corrigido_via_payload:
                print("      Ajuste exato dos 3 status aplicado diretamente no payload JSON!")
            cap_base["post_data"] = novo_post
            resp_ajuste = chamar_api_os(
                context, page, cap_base["url"], cap_base["method"], cap_base["headers"], cap_base["post_data"]
            )
            if resp_ajuste["ok"] and resp_ajuste["data"] is not None:
                cap_base["payload"] = resp_ajuste["data"]
                cap_base["lista"] = extrair_lista_da_resposta(resp_ajuste["data"], cap_base["caminho_lista"])
                cap_base["paginador"] = extrair_paginador(resp_ajuste["data"], cap_base["caminho_lista"])

        if cap_base["post_data"]:
            print(f"      Filtro enviado à API: {cap_base['post_data']}")

        total_esperado = cap_base["paginador"]["total"]
        qtd_exibida = total_esperado if total_esperado is not None else len(cap_base["lista"])
        print(f"3/4 - Filtro aplicado! Total retornado para Hoje + Amanhã (3 status): {qtd_exibida} O.S.")

        if total_esperado == 0 or (not cap_base["lista"] and total_esperado in (0, None)):
            context.close()
        else:
            cfg = detectar_formato_paginacao(cap_base)
            fim_natural = False
            lote_escolhido = None
            prox_pag = cfg["inicio_pag"]

            if total_esperado is not None and len(cap_base["lista"]) >= total_esperado:
                adicionar_lote_ciclo(cap_base["lista"])
                fim_natural = True

            if not fim_natural and cfg["tem_paginado_na_rota"]:
                for lote_cand in LOTES_TURBO_TESTE:
                    u1, b1 = montar_url_e_body_os(cap_base, cfg, cfg["inicio_pag"], lote_cand)
                    r1 = chamar_api_os(context, page, u1, cap_base["method"], cap_base["headers"], b1)
                    if not (r1["ok"] and r1["data"] is not None):
                        continue
                    l1 = extrair_lista_da_resposta(r1["data"], cap_base["caminho_lista"])
                    pag_m1 = extrair_paginador(r1["data"], cap_base["caminho_lista"])
                    if pag_m1["total"] is not None:
                        total_esperado = pag_m1["total"]

                    if total_esperado is not None and len(l1) >= total_esperado and len(l1) > 0:
                        adicionar_lote_ciclo(l1)
                        fim_natural = True
                        print(f"      Modo Turbo (/paginado/{lote_cand}): todas as {len(registros_ciclo)} O.S. coletadas em 1 lote!")
                        break

                    if len(l1) > len(cap_base["lista"]):
                        u2, b2 = montar_url_e_body_os(cap_base, cfg, cfg["inicio_pag"] + 1, lote_cand)
                        r2 = chamar_api_os(context, page, u2, cap_base["method"], cap_base["headers"], b2)
                        if r2["ok"] and r2["data"] is not None:
                            l2 = extrair_lista_da_resposta(r2["data"], cap_base["caminho_lista"])
                            if l2 and {chave_unica_os(x) for x in l2} != {chave_unica_os(x) for x in l1}:
                                lote_escolhido = lote_cand
                                adicionar_lote_ciclo(l1)
                                adicionar_lote_ciclo(l2)
                                pag_m2 = extrair_paginador(r2["data"], cap_base["caminho_lista"])
                                if pag_m2["total"] is not None:
                                    total_esperado = pag_m2["total"]
                                print(
                                    f"      Modo Turbo (/paginado/{lote_escolhido}) ativo | "
                                    f"Acumulado: {len(registros_ciclo)} / {total_esperado or '?'}"
                                )
                                if (pag_m2["tem_chave_next"] and pag_m2["next_page_url"] is None) or (
                                    pag_m2["last_page"] and (cfg["inicio_pag"] + 1) >= pag_m2["last_page"]
                                ):
                                    fim_natural = True
                                prox_pag = cfg["inicio_pag"] + 2
                                break

            if lote_escolhido is None and not fim_natural:
                adicionar_lote_ciclo(cap_base["lista"])
                prox_pag = cfg["inicio_pag"] + 1

            paginas_sem_novos = 0
            for _ in range(MAX_PAGINAS_SEGURANCA):
                if fim_natural:
                    break
                if total_esperado is not None and len(registros_ciclo) >= total_esperado:
                    fim_natural = True
                    break

                u_px, b_px = montar_url_e_body_os(cap_base, cfg, prox_pag, lote_escolhido)
                r_px = chamar_api_os(context, page, u_px, cap_base["method"], cap_base["headers"], b_px)
                if not r_px["ok"] or r_px["data"] is None:
                    break

                lista_px = extrair_lista_da_resposta(r_px["data"], cap_base["caminho_lista"])
                if not lista_px:
                    fim_natural = True
                    break

                pag_mx = extrair_paginador(r_px["data"], cap_base["caminho_lista"])
                if pag_mx["total"] is not None:
                    total_esperado = pag_mx["total"]

                novos = adicionar_lote_ciclo(lista_px)
                print(f"      Página {prox_pag} (+{novos} O.S.) | Acumulado no ciclo: {len(registros_ciclo)} / {total_esperado or '?'}")

                if (pag_mx["tem_chave_next"] and pag_mx["next_page_url"] is None) or (
                    pag_mx["last_page"] and prox_pag >= pag_mx["last_page"]
                ):
                    fim_natural = True
                    break

                if novos == 0:
                    paginas_sem_novos += 1
                    if paginas_sem_novos >= 2:
                        fim_natural = True
                        break
                else:
                    paginas_sem_novos = 0

                prox_pag += 1

            if not fim_natural and (total_esperado is None or len(registros_ciclo) < total_esperado):
                for _ in range(MAX_PAGINAS_SEGURANCA):
                    qtd_antes = len(capturas_os)
                    acao = clicar_proximo_hubsoft_ui(page)
                    if acao["status"] != "clicou":
                        break
                    for _ in range(30):
                        if len(capturas_os) > qtd_antes:
                            break
                        page.wait_for_timeout(300)
                    else:
                        break
                    adicionar_lote_ciclo(capturas_os[-1]["lista"])
                    if total_esperado and len(registros_ciclo) >= total_esperado:
                        break

            context.close()

    print("4/4 - Analisando e atualizando o arquivo JSON...")
    # Só com a coleta completa as abertas que não voltaram saem na hora. A
    # lista anda durante a paginação (OS entram/saem), então a contagem quase
    # nunca bate exata: aceita até 1% a menos.
    coleta_completa = bool(total_esperado) and len(registros_ciclo) >= total_esperado * 0.99
    banco_atualizado, colunas_ordenadas, stats = sincronizar_e_limpar_base(
        registros_ciclo, agora=datetime.now(), inicio_consulta=dt_hoje if coleta_completa else None
    )
    salvar_arquivo_json(banco_atualizado)

    resumo_status_str = " | ".join(f"{k}: {v}" for k, v in sorted(stats["por_status"].items()))
    print(
        f"RESUMO DA ATUALIZAÇÃO:\n"
        f"  • Base anterior no disco:           {stats['antes']} O.S.\n"
        f"  • Recebidas na consulta filtrada:   {stats['recebidas_api']} O.S.\n"
        f"  • Novas inseridas:                  {stats['novas']} O.S.\n"
        f"  • Existentes com dados alterados:   {stats['alteradas']} O.S.\n"
        f"  • Existentes sem mudança:           {stats['sem_alteracao']} O.S.\n"
        f"  • Finalizadas mantidas (até {DIAS_RETENCAO_FINALIZADAS} dias): {stats['finalizadas_mantidas']} O.S.\n"
        f"  • Finalizadas excluídas (após {DIAS_RETENCAO_FINALIZADAS} dias): {stats['excluidas_pos_2_dias'] + stats['ignoradas_ja_expiradas']} O.S.\n"
        f"  • Sem aparecer na API há +48h:      {stats['excluidas_sem_verificacao']} O.S. (removidas)\n"
        f"  • Abertas fora da consulta (completa): {stats['excluidas_fora_da_consulta']} O.S. (removidas)\n"
        f"  • Abertas que faltaram 1 vez (mantidas): {stats.get('faltaram_uma_vez', 0)} O.S.\n"
        f"  • Contagem por Status na base:      {resumo_status_str or 'vazio'}\n"
        f"  • TOTAL ATUAL NO JSON:              {stats['total_final']} O.S."
    )
    print(f"Arquivo sincronizado:\n  -> {ARQUIVO_JSON}")
    return stats


# ================= STATUS PARA O CRONÔMETRO DO ISP =================

def iso_com_fuso(dt=None):
    """ISO 8601 com o fuso da máquina (ex.: 2026-12-21T14:20:15-03:00)."""
    return (dt or datetime.now()).astimezone().isoformat(timespec="seconds")


def ler_status_coleta():
    try:
        with open(ARQUIVO_STATUS, "r", encoding="utf-8") as f:
            dados = json.load(f)
        return dados if isinstance(dados, dict) else {}
    except Exception:
        return {}


def gravar_status_coleta(dados):
    """Grava de forma atômica: o ISP nunca lê um arquivo pela metade."""
    tmp = ARQUIVO_STATUS + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(dados, f, ensure_ascii=False, indent=2)
        os.replace(tmp, ARQUIVO_STATUS)
    except Exception as erro:
        print(f"Aviso: não foi possível gravar {ARQUIVO_STATUS}: {erro}")


def contar_os_no_json():
    try:
        with open(ARQUIVO_JSON, "r", encoding="utf-8") as f:
            dados = json.load(f)
        return len(dados) if isinstance(dados, list) else None
    except Exception:
        return None


def main():
    carregar_env_simples()
    print(f"=== MONITOR AUTOMÁTICO DE O.S. HUBSOFT ({INTERVALO_MINUTOS} EM {INTERVALO_MINUTOS} MIN | NAVEGADOR OCULTO) ===")

    usuario = os.environ.get("HUBSOFT_USER", "").strip()
    senha = os.environ.get("HUBSOFT_PASS", "").strip()

    if not usuario and sys.stdin.isatty():
        usuario = input(
            "E-mail/usuário do Hubsoft (Enter para usar sessão salva, ou digite para auto-login se expirar): "
        ).strip()
        if usuario:
            senha = getpass("Senha do Hubsoft (ficará oculta): ")

    intervalo_seg = INTERVALO_MINUTOS * 60

    while True:
        anterior = ler_status_coleta()
        total_anterior = anterior.get("total_os")
        if total_anterior is None:
            total_anterior = contar_os_no_json()

        inicio = datetime.now()
        gravar_status_coleta({
            "em_coleta": True,
            "inicio_coleta_atual_iso": iso_com_fuso(inicio),
            "ultima_atualizacao_iso": anterior.get("ultima_atualizacao_iso"),
            "proxima_atualizacao_iso": None,
            "intervalo_segundos": intervalo_seg,
            "sucesso": True,
            "total_os": total_anterior,
            "erro": None,
        })

        try:
            stats = executar_ciclo_coleta(usuario=usuario, senha=senha, headless_padrao=NAVEGADOR_INVISIVEL)
            fim = datetime.now()
            proxima = fim + timedelta(seconds=intervalo_seg)
            gravar_status_coleta({
                "em_coleta": False,
                "inicio_coleta_atual_iso": None,
                "ultima_atualizacao_iso": iso_com_fuso(fim),
                "proxima_atualizacao_iso": iso_com_fuso(proxima),
                "intervalo_segundos": intervalo_seg,
                "duracao_coleta_seg": round((fim - inicio).total_seconds(), 1),
                "sucesso": True,
                "total_os": (stats or {}).get("total_final", total_anterior),
                "por_status": (stats or {}).get("por_status"),
                "erro": None,
            })
        except KeyboardInterrupt:
            gravar_status_coleta({
                **anterior,
                "em_coleta": False,
                "inicio_coleta_atual_iso": None,
                "proxima_atualizacao_iso": None,
                "sucesso": False,
                "erro": "Coletor encerrado manualmente (Ctrl+C).",
            })
            print("\nMonitoramento encerrado pelo usuário (Ctrl+C).")
            break
        except Exception as erro:
            print(f"\n[ERRO NO CICLO] {erro}")
            fim = datetime.now()
            proxima = fim + timedelta(seconds=intervalo_seg)
            gravar_status_coleta({
                "em_coleta": False,
                "inicio_coleta_atual_iso": None,
                # Mantém o horário da última coleta VÁLIDA: o cronômetro do ISP
                # mostra há quanto tempo os dados estão parados.
                "ultima_atualizacao_iso": anterior.get("ultima_atualizacao_iso"),
                "proxima_atualizacao_iso": iso_com_fuso(proxima),
                "intervalo_segundos": intervalo_seg,
                "duracao_coleta_seg": round((fim - inicio).total_seconds(), 1),
                "sucesso": False,
                "total_os": total_anterior,
                "erro": str(erro)[:500],
            })

        espera = max(0.0, (proxima - datetime.now()).total_seconds())
        print(
            f"\nAguardando {int(espera // 60)}m{int(espera % 60):02d}s... "
            f"Próxima execução às {proxima.strftime('%H:%M:%S')} (Ctrl+C para encerrar)."
        )
        try:
            time.sleep(espera)
        except KeyboardInterrupt:
            atual = ler_status_coleta()
            gravar_status_coleta({**atual, "proxima_atualizacao_iso": None,
                                  "erro": "Coletor encerrado manualmente (Ctrl+C)."})
            print("\nMonitoramento encerrado pelo usuário (Ctrl+C).")
            break


if __name__ == "__main__":
    main()

