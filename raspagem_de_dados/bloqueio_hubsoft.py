"""Cria bloqueios de horário na Agenda de Técnicos do Hubsoft.

Chamado pelo ISP (src/lib/hubsoft/timeBlockWorker.ts), um lote por usuário:
recebe no stdin um JSON {"conta": {"email", "senha", "perfil"}, "simular",
"verificar", "bloqueios": [...], "consultas": [...], "desbloqueios": [...]}
e devolve na última linha do stdout {"login", "resultados", "consultas",
"desbloqueios"}.
Os avisos vão para o stderr (nunca a senha).

Faz o mesmo caminho de quem usa a tela: Agenda de Técnicos → Opções →
Bloqueio de Horário → filtra o técnico → Adicionar Bloqueio de Horário →
descrição, data/hora de início e de término → Salvar. Antes de salvar,
confere no próprio formulário do Hubsoft se ficou tudo como pedido; se não
ficou, não salva. Com "simular", preenche e fecha sem salvar.

Consultar: escolhe os técnicos no filtro "Técnicos" da agenda e lê os
bloqueios que o Hubsoft devolve (inclusive os feitos fora do ISP).

Desbloquear: escolhe o técnico no filtro, vai até a semana do bloqueio, clica
no bloco cinza, confere que abriu o bloqueio certo e clica na lixeira do
"Editar Bloqueio de Horário".

Cada usuário do ISP entra com a própria conta do Hubsoft, num perfil de
navegador só dele (sessao_bloqueio/<id do usuário>): o bloqueio fica no nome
de quem bloqueou. Nunca usa a conta do coletor.
"""

import json
import os
import re
import shutil
import sys
from datetime import datetime

from playwright.sync_api import sync_playwright

from monitor_os_hubsoft import PASTA_BASE, clicar_botao_login

URL_AGENDA = "https://allrede.hubsoft.com.br/atendimento_os/agenda_tecnico"
PASTA_SESSAO_BLOQUEIO = os.path.join(PASTA_BASE, "sessao_bloqueio")
TRECHO_API = "/ordem_servico/agenda_tecnico/bloqueio_horario"


def log(msg):
    print(f"[bloqueio {datetime.now().strftime('%H:%M:%S')}] {msg}", file=sys.stderr, flush=True)


def pasta_perfil(conta, limpar=False):
    """Perfil de navegador da conta. Troca de e-mail (ou teste de login) começa do zero."""
    perfil = re.sub(r"[^A-Za-z0-9_-]", "", str(conta.get("perfil") or ""))
    if not perfil:
        raise RuntimeError("Conta do Hubsoft sem identificação.")
    pasta = os.path.join(PASTA_SESSAO_BLOQUEIO, perfil)
    marca = os.path.join(pasta, ".conta_isp")
    email = (conta.get("email") or "").strip().lower()
    anterior = ""
    if os.path.exists(marca):
        with open(marca, encoding="utf-8") as f:
            anterior = f.read().strip()
    if limpar or (os.path.isdir(pasta) and anterior != email):
        shutil.rmtree(pasta, ignore_errors=True)
    os.makedirs(pasta, exist_ok=True)
    with open(marca, "w", encoding="utf-8") as f:
        f.write(email)
    return pasta


def abrir(p, pasta):
    args = ["--disable-blink-features=AutomationControlled"]
    if sys.platform.startswith("linux"):
        args += ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
    return p.chromium.launch_persistent_context(
        pasta,
        headless=True,
        viewport={"width": 1600, "height": 950},
        ignore_https_errors=True,
        args=args,
    )


def garantir_login(page, conta):
    page.goto(URL_AGENDA, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)
    if "login" not in page.url.lower():
        return
    usuario = (conta.get("email") or "").strip()
    senha = conta.get("senha") or ""
    if not usuario or not senha:
        raise RuntimeError("Conta do Hubsoft sem e-mail ou senha.")
    log("Entrando no Hubsoft com a conta do usuário.")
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
        raise RuntimeError("Não foi possível entrar no Hubsoft com esse e-mail e senha.")
    page.goto(URL_AGENDA, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(5000)
    if "agenda_tecnico" not in page.url:
        raise RuntimeError(
            "Entrou no Hubsoft, mas não chegou na Agenda de Técnicos "
            "(verificação em duas etapas ou falta de permissão?)."
        )


def abrir_aba_bloqueio(page):
    page.locator("button[ng-click*=\"gotoOpenSidenav('filtros')\"]").first.click()
    page.wait_for_timeout(1500)
    page.locator("md-tab-item:has-text('Bloqueio de Horário')").first.click()
    page.wait_for_timeout(1500)


def nomes_tecnicos(page):
    """id → nome do técnico, da lista da própria tela (vm.tecnicos)."""
    for _ in range(30):
        nomes = ler_nomes(page)
        if nomes:
            return nomes
        page.wait_for_timeout(1000)
    raise RuntimeError("A Agenda de Técnicos do Hubsoft não carregou a lista de técnicos.")


def ler_nomes(page):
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
    digitos = hora.replace(":", "")
    campo.type(digitos if len(digitos) == 6 else digitos + "00", delay=40)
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


VM_AGENDA = """angular.element(document.querySelector('hubsoft-ordem-servico-agenda-tecnico'))
    .controller('hubsoftOrdemServicoAgendaTecnico')"""


def voltar_para_agenda(page):
    page.goto(URL_AGENDA, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(3000)
    nomes_tecnicos(page)


def selecionar_tecnicos(page, ids, nomes):
    """Escolhe os técnicos no filtro "Técnicos" da agenda, como na tela, e
    devolve a resposta do Hubsoft (ordens de serviço e bloqueios deles)."""
    # Começa do filtro vazio (a tela guarda o último filtro usado).
    page.evaluate(
        f"""() => {{ const vm = {VM_AGENDA}; vm.filtros.tecnico = [];
            angular.element(document.body).scope().$applyAsync(); }}"""
    )
    page.wait_for_timeout(500)
    page.locator("md-select[ng-model='vm.filtros.tecnico']").first.click()
    page.wait_for_timeout(1200)
    menu = page.locator("md-select-menu").last
    busca = menu.locator("input").first
    for tecnico_id in ids:
        nome = nomes.get(str(tecnico_id))
        if not nome:
            raise RuntimeError(f"Técnico {tecnico_id} não existe na Agenda de Técnicos do Hubsoft.")
        busca.fill(nome.split(" - ")[-1].strip()[:30])
        opcoes = menu.locator("md-option")
        clicou = False
        # A lista do filtro demora um pouco para se atualizar: procura por até 10 s.
        for _ in range(20):
            page.wait_for_timeout(500)
            for k in range(opcoes.count()):
                opcao = opcoes.nth(k)
                if not opcao.is_visible():
                    continue
                oid = opcao.evaluate("e => { const s = angular.element(e).scope(); return s && s.usuario ? s.usuario.id : null; }")
                if oid == int(tecnico_id):
                    if opcao.get_attribute("aria-selected") != "true":
                        opcao.click()
                    clicou = True
                    break
            if clicou:
                break
        if not clicou:
            raise RuntimeError(f"Técnico {nome} não apareceu no filtro de técnicos da agenda.")
    with page.expect_response(
        lambda r: r.url.endswith("/ordem_servico/tecnico") and r.request.method == "POST", timeout=30000
    ) as resp_info:
        page.keyboard.press("Escape")
    dados = resp_info.value.json()
    page.wait_for_timeout(1500)
    if dados.get("status") != "success":
        raise RuntimeError(f"Hubsoft não devolveu a agenda: {dados.get('msg')}")
    return dados


def selecionar_ou_fechar(page, ids, nomes):
    for tentativa in range(2):
        try:
            return selecionar_tecnicos(page, ids, nomes)
        except Exception:
            # Não deixa o filtro aberto travando o próximo pedido; recarrega a agenda
            # e tenta mais uma vez.
            if page.locator("md-select-menu").count():
                page.keyboard.press("Escape")
                page.wait_for_timeout(1500)
            voltar_para_agenda(page)
            if tentativa == 1:
                raise


def consultar_bloqueios(page, item, nomes):
    """Bloqueios dos técnicos que ainda não terminaram."""
    ids = [int(t) for t in item.get("tecnicoIds") or []]
    dados = selecionar_ou_fechar(page, ids, nomes)
    agora = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    lista = []
    for b in dados.get("bloqueios") or []:
        if b.get("deleted_at") or int(b.get("id_usuario") or 0) not in ids:
            continue
        if (b.get("data_fim") or "") < agora:
            continue
        lista.append({
            "id": b.get("id_usuario_bloqueio_horario"),
            "tecnicoId": int(b.get("id_usuario")),
            "descricao": b.get("descricao") or "",
            "inicio": (b.get("data_inicio") or "")[:16],
            "fim": (b.get("data_fim") or "")[:16],
        })
    lista.sort(key=lambda b: (b["tecnicoId"], b["inicio"]))
    return {"ok": True, "bloqueios": lista}


def bloqueio_aberto(page):
    return page.evaluate(
        """() => {
            const el = document.querySelector('md-dialog hubsoft-agenda-bloqueio-horario');
            const vm = el && angular.element(el).controller('hubsoftAgendaBloqueioHorario');
            return vm && vm.bloqueio ? vm.bloqueio.id_usuario_bloqueio_horario : null;
        }"""
    )


def desbloquear(page, item, nomes, simular):
    """Agenda → técnico no filtro → vai até a semana do bloqueio → clica no
    bloco cinza → confere que é o bloqueio certo → lixeira."""
    alvo = int(item["hubsoftBlockId"])
    dados = selecionar_ou_fechar(page, [int(item["tecnicoId"])], nomes)
    existe = any(int(b.get("id_usuario_bloqueio_horario") or 0) == alvo for b in dados.get("bloqueios") or [])
    if not existe:
        raise RuntimeError("Esse bloqueio não existe mais na agenda do Hubsoft (já foi apagado?).")
    data = (item.get("inicio") or "")[:10]
    if data:
        # Mostra a semana do bloqueio (como clicar nas setas até ela).
        mudou = page.evaluate(
            f"""(d) => {{ const vm = {VM_AGENDA}; const v = vm.calendar.getView();
                const alvo = moment(d); const fora = alvo.isBefore(v.start) || !alvo.isBefore(v.end);
                vm.calendar.gotoDate(alvo); return fora; }}""",
            data,
        )
        # Semana nova: a agenda recarrega os eventos do técnico.
        page.wait_for_timeout(4000 if mudou else 1000)
    eventos = page.locator(".fc-event").filter(has_text="BLOQUEIO DE HOR")
    for k in range(eventos.count()):
        eventos.nth(k).dispatch_event("click")
        try:
            page.wait_for_selector("md-dialog button[ng-click='vm.destroy()']", timeout=8000)
        except Exception:
            continue
        page.wait_for_timeout(500)
        if bloqueio_aberto(page) != alvo:
            fechar_dialogo(page)
            continue
        if simular:
            fechar_dialogo(page)
            return {"ok": True, "simulado": True}
        with page.expect_response(
            lambda r: TRECHO_API in r.url and r.request.method == "DELETE", timeout=30000
        ) as resp_info:
            page.locator("md-dialog button[ng-click='vm.destroy()']").first.click()
        resp = resp_info.value
        try:
            res = resp.json()
        except Exception:
            res = {}
        page.wait_for_timeout(1000)
        fechar_dialogo(page)
        if resp.status != 200 or res.get("status") != "success":
            raise RuntimeError(f"Hubsoft recusou o desbloqueio: {res.get('msg') or f'HTTP {resp.status}'}")
        return {"ok": True}
    raise RuntimeError("O bloqueio não apareceu na agenda do técnico para clicar.")


def main():
    entrada = json.loads(sys.stdin.read() or "{}")
    simular = bool(entrada.get("simular"))
    verificar = bool(entrada.get("verificar"))
    conta = entrada.get("conta") or {}
    itens = entrada.get("bloqueios") or []
    remocoes = entrada.get("desbloqueios") or []
    consultas = entrada.get("consultas") or []
    saida = {"login": {"ok": False}, "resultados": [], "desbloqueios": [], "consultas": []}
    feitas_consultas = saida["consultas"]
    resultados = saida["resultados"]
    feitos_remocao = saida["desbloqueios"]

    def falhar_resto(msg):
        ja = {r["id"] for r in resultados}
        for item in itens:
            if item.get("id") not in ja:
                resultados.append({"id": item.get("id"), "ok": False, "erro": msg})
        ja = {r["id"] for r in feitos_remocao}
        for item in remocoes:
            if item.get("id") not in ja:
                feitos_remocao.append({"id": item.get("id"), "ok": False, "erro": msg})
        ja = {r["id"] for r in feitas_consultas}
        for item in consultas:
            if item.get("id") not in ja:
                feitas_consultas.append({"id": item.get("id"), "ok": False, "erro": msg})

    try:
        pasta = pasta_perfil(conta, limpar=verificar)
    except Exception as erro:
        saida["login"] = {"ok": False, "erro": str(erro)}
        falhar_resto(str(erro))
        print(json.dumps(saida, ensure_ascii=False))
        return

    with sync_playwright() as p:
        ctx = abrir(p, pasta)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            garantir_login(page, conta)
            saida["login"] = {"ok": True}
            nomes = nomes_tecnicos(page)
            if itens:
                abrir_aba_bloqueio(page)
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
                    msg = str(erro).splitlines()[0][:400]
                    log(f"{nome or item.get('tecnicoId')}: {msg}")
                    resultados.append({"id": item.get("id"), "ok": False, "erro": msg})
                    page.screenshot(path=os.path.join(PASTA_BASE, "debug_bloqueio.png"))
            if remocoes or consultas:
                voltar_para_agenda(page)
            for item in consultas:
                try:
                    res = consultar_bloqueios(page, item, nomes)
                    res["id"] = item.get("id")
                    feitas_consultas.append(res)
                    log(f"Consulta: {len(res['bloqueios'])} bloqueio(s) em aberto.")
                except Exception as erro:
                    msg = str(erro).splitlines()[0][:400]
                    log(f"Consulta: {msg}")
                    feitas_consultas.append({"id": item.get("id"), "ok": False, "erro": msg})
            for item in remocoes:
                try:
                    res = desbloquear(page, item, nomes, simular)
                    res["id"] = item.get("id")
                    feitos_remocao.append(res)
                    log(f"Desbloqueio {item.get('hubsoftBlockId')}: ok")
                except Exception as erro:
                    msg = str(erro).splitlines()[0][:400]
                    log(f"Desbloqueio {item.get('hubsoftBlockId')}: {msg}")
                    feitos_remocao.append({"id": item.get("id"), "ok": False, "erro": msg})
                    page.screenshot(path=os.path.join(PASTA_BASE, "debug_bloqueio.png"))
                    fechar_dialogo(page)
        except Exception as erro:
            msg = str(erro).splitlines()[0][:400]
            log(f"Falha geral: {msg}")
            if not saida["login"].get("ok"):
                saida["login"] = {"ok": False, "erro": msg}
            falhar_resto(msg)
        finally:
            ctx.close()
    print(json.dumps(saida, ensure_ascii=False))


if __name__ == "__main__":
    main()
