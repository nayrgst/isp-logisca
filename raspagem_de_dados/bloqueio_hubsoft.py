"""Cria bloqueios de horário na Agenda de Técnicos do Hubsoft.

Chamado pelo ISP (src/lib/hubsoft/timeBlockWorker.ts), um lote por vez:
recebe no stdin um JSON {"simular": bool, "bloqueios": [...]} e devolve na
última linha do stdout {"resultados": [...]}. Os avisos vão para o stderr.

Faz o mesmo caminho de quem usa a tela: Agenda de Técnicos → Opções →
Bloqueio de Horário → filtra o técnico → Adicionar Bloqueio de Horário →
descrição, data/hora de início e de término → Salvar. Antes de salvar,
confere no próprio formulário do Hubsoft se ficou tudo como pedido; se não
ficou, não salva. Com "simular", preenche e fecha sem salvar.

Usa um perfil de navegador próprio (sessao_bloqueio), para não disputar o
do coletor, e as mesmas credenciais dele (raspagem_de_dados/.env).
"""

import json
import os
import shutil
import sys
from datetime import datetime

from playwright.sync_api import sync_playwright

from monitor_os_hubsoft import PASTA_BASE, PASTA_SESSAO, carregar_env_simples, clicar_botao_login

URL_AGENDA = "https://allrede.hubsoft.com.br/atendimento_os/agenda_tecnico"
PASTA_SESSAO_BLOQUEIO = os.path.join(PASTA_BASE, "sessao_bloqueio")
TRECHO_API = "/ordem_servico/agenda_tecnico/bloqueio_horario"


def log(msg):
    print(f"[bloqueio {datetime.now().strftime('%H:%M:%S')}] {msg}", file=sys.stderr, flush=True)


def preparar_perfil():
    """Na primeira vez, aproveita a sessão já logada do coletor."""
    if os.path.isdir(PASTA_SESSAO_BLOQUEIO) or not os.path.isdir(PASTA_SESSAO):
        return
    shutil.copytree(
        PASTA_SESSAO,
        PASTA_SESSAO_BLOQUEIO,
        ignore=shutil.ignore_patterns("Singleton*", "*.lock", "Cache", "Code Cache", "GPUCache"),
    )


def abrir(p):
    args = ["--disable-blink-features=AutomationControlled"]
    if sys.platform.startswith("linux"):
        args += ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
    return p.chromium.launch_persistent_context(
        PASTA_SESSAO_BLOQUEIO,
        headless=True,
        viewport={"width": 1600, "height": 950},
        ignore_https_errors=True,
        args=args,
    )


def garantir_login(page):
    page.goto(URL_AGENDA, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)
    if "login" not in page.url.lower():
        return
    usuario = os.environ.get("HUBSOFT_USER", "").strip()
    senha = os.environ.get("HUBSOFT_PASS", "").strip()
    if not usuario or not senha:
        raise RuntimeError("Sessão do Hubsoft expirada e sem credenciais no .env do coletor.")
    log("Sessão expirada; entrando de novo.")
    campo_usuario = page.locator(
        "input[type='email']:visible, input[type='text']:visible, input:not([type]):visible"
    )
    campo_senha = page.locator("input[type='password']:visible")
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
        page.wait_for_timeout(6000)
    if "login" in page.url.lower():
        raise RuntimeError("Não foi possível entrar no Hubsoft.")
    page.goto(URL_AGENDA, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)


def abrir_aba_bloqueio(page):
    page.locator("button[ng-click*=\"gotoOpenSidenav('filtros')\"]").first.click()
    page.wait_for_timeout(1500)
    page.locator("md-tab-item:has-text('Bloqueio de Horário')").first.click()
    page.wait_for_timeout(1500)


def nomes_tecnicos(page):
    """id → nome do técnico, da lista da própria tela (vm.tecnicos)."""
    return page.evaluate(
        """() => {
            const el = document.querySelector('hubsoft-ordem-servico-agenda-tecnico');
            const vm = el && angular.element(el).controller('hubsoftOrdemServicoAgendaTecnico');
            const out = {};
            ((vm && vm.tecnicos) || []).forEach(t => { out[String(t.id)] = t.name; });
            return out;
        }"""
    )


def normalizar(texto):
    return " ".join((texto or "").split()).lower()


def br(data_iso):
    a, m, d = data_iso.split("-")
    return f"{d}/{m}/{a}"


def preencher_data(page, campo, data_iso):
    # O calendário abre ao focar e cobre os outros campos: digita e fecha.
    campo.focus()
    campo.fill("")
    campo.type(br(data_iso), delay=40)
    page.wait_for_timeout(300)
    campo.press("Escape")
    page.wait_for_timeout(300)


def preencher_hora(campo, hora):
    campo.focus()
    campo.fill("")
    # A máscara do Hubsoft é HH:mm:ss (6 dígitos); com 4 o campo fica vazio.
    campo.type(hora.replace(":", "") + "00", delay=40)
    campo.press("Tab")


def modelo_do_formulario(page):
    return page.evaluate(
        """() => {
            const el = document.querySelector('md-dialog hubsoft-agenda-bloqueio-horario');
            const vm = el && angular.element(el).controller('hubsoftAgendaBloqueioHorario');
            if (!vm || !vm.bloqueio) return null;
            const b = vm.bloqueio;
            return {
                usuario: b.usuario ? b.usuario.id : null,
                descricao: b.descricao || null,
                data_inicio: b.data_inicio || null,
                hora_inicio: b.hora_inicio || null,
                data_fim: b.data_fim || null,
                hora_fim: b.hora_fim || null,
            };
        }"""
    )


def fechar_dialogo(page):
    # O Escape nem sempre chega ao diálogo; fecha pelo próprio $mdDialog do Hubsoft.
    page.evaluate(
        """() => {
            const inj = angular.element(document.body).injector();
            if (inj) inj.get('$mdDialog').cancel();
        }"""
    )
    try:
        page.wait_for_selector("md-dialog", state="detached", timeout=8000)
    except Exception:
        page.keyboard.press("Escape")
        page.wait_for_timeout(1000)


def criar_bloqueio(page, item, nome, simular):
    tecnico_id = int(item["tecnicoId"])
    data_ini, hora_ini = item["inicio"].split(" ")
    data_fim, hora_fim = item["fim"].split(" ")

    busca = page.locator("input[ng-model='vm.busca']").first
    busca.fill(nome)
    busca.press("End")
    page.wait_for_timeout(800)
    linhas = page.locator("md-list-item:has(button[ng-click*='gotoAdicionarBloqueioHorario'])")
    alvo = None
    for i in range(linhas.count()):
        if normalizar(linhas.nth(i).locator("h3").inner_text()) == normalizar(nome):
            alvo = linhas.nth(i)
            break
    if alvo is None:
        raise RuntimeError("Técnico não apareceu na lista de bloqueio de horário do Hubsoft.")
    alvo.locator("button[ng-click*='gotoAdicionarBloqueioHorario']").click()
    page.wait_for_selector("md-dialog input[name='descricao']", timeout=15000)
    page.wait_for_timeout(800)

    dialogo = page.locator("md-dialog").last
    dialogo.locator("input[name='descricao']").fill(item["descricao"])
    datas = dialogo.locator("input.md-datepicker-input")
    preencher_data(page, datas.nth(0), data_ini)
    preencher_hora(dialogo.locator("input[name='hora_inicio']"), hora_ini)
    preencher_data(page, datas.nth(1), data_fim)
    preencher_hora(dialogo.locator("input[name='hora_fim']"), hora_fim)
    page.wait_for_timeout(500)

    modelo = modelo_do_formulario(page) or {}
    esperado = {"usuario": tecnico_id, "data_inicio": data_ini, "data_fim": data_fim}
    divergente = [k for k, v in esperado.items() if modelo.get(k) != v]
    for k, hora in (("hora_inicio", hora_ini), ("hora_fim", hora_fim)):
        if not str(modelo.get(k) or "").startswith(hora):
            divergente.append(k)
    if modelo.get("descricao") != item["descricao"]:
        divergente.append("descricao")
    if divergente:
        fechar_dialogo(page)
        raise RuntimeError(f"Formulário do Hubsoft ficou diferente do pedido ({', '.join(divergente)}): {modelo}")

    if simular:
        log(f"Simulação OK para {nome}: {modelo}")
        fechar_dialogo(page)
        return {"ok": True, "simulado": True, "formulario": modelo}

    with page.expect_response(
        lambda r: TRECHO_API in r.url and r.request.method == "POST", timeout=30000
    ) as resp_info:
        dialogo.locator("button[ng-click='vm.save()']").click()
    resp = resp_info.value
    try:
        dados = resp.json()
    except Exception:
        dados = {}
    page.wait_for_timeout(1000)
    if resp.status != 200 or dados.get("status") != "success":
        fechar_dialogo(page)
        raise RuntimeError(f"Hubsoft recusou o bloqueio: {dados.get('msg') or f'HTTP {resp.status}'}")
    bloqueio = dados.get("bloqueio") or {}
    fechar_dialogo(page)
    return {"ok": True, "hubsoftBlockId": bloqueio.get("id_usuario_bloqueio_horario")}


def main():
    entrada = json.loads(sys.stdin.read() or "{}")
    simular = bool(entrada.get("simular"))
    itens = entrada.get("bloqueios") or []
    resultados = []
    carregar_env_simples()
    preparar_perfil()
    with sync_playwright() as p:
        ctx = abrir(p)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            garantir_login(page)
            abrir_aba_bloqueio(page)
            nomes = nomes_tecnicos(page)
            for item in itens:
                nome = nomes.get(str(item.get("tecnicoId")))
                try:
                    if not nome:
                        raise RuntimeError("Técnico não existe na Agenda de Técnicos do Hubsoft.")
                    res = criar_bloqueio(page, item, nome, simular)
                    res["id"] = item.get("id")
                    resultados.append(res)
                    log(f"{nome}: ok")
                except Exception as erro:
                    log(f"{nome or item.get('tecnicoId')}: {str(erro).splitlines()[0]}")
                    resultados.append({"id": item.get("id"), "ok": False, "erro": str(erro).splitlines()[0][:400]})
                    page.screenshot(path=os.path.join(PASTA_BASE, "debug_bloqueio.png"))
        except Exception as erro:
            log(f"Falha geral: {erro}")
            feitos = {r["id"] for r in resultados}
            for item in itens:
                if item.get("id") not in feitos:
                    resultados.append({"id": item.get("id"), "ok": False, "erro": str(erro)[:400]})
        finally:
            ctx.close()
    print(json.dumps({"resultados": resultados}, ensure_ascii=False))


if __name__ == "__main__":
    main()
