'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { ClosureAgent } from '@prisma/client';
import type { Regional } from '@/lib/regional';
import { registerClosure } from '@/app/actions/closure';
import { AGENT_VALUES, agentLabels, type ClosureCounts } from '@/lib/closure';
import { formatDateKeyBR } from '@/lib/schedule';
import { useStoredState } from '@/lib/useStoredState';
import { DEFAULT_REGIONAL_VIEW, parseRegionalView, REGIONAL_VIEW_STORAGE_KEY } from '@/lib/regionalView';
import { Button } from '@/components/ui/Button';

type ToolTab = 'CLOSURE' | 'ANTICIPATION' | 'NONCONFORMITY';
// Com tom: antes toda mensagem saía em verde, inclusive "Não foi possível copiar".
type Feedback = { text: string; tone: 'ok' | 'error' } | null;
type ClosureType = 'DELIVERY' | 'FIELD';
type SectorKey =
  | 'COMERCIAL_INTERNO'
  | 'CRM'
  | 'REVENDA'
  | 'ASR'
  | 'MUNDIALE'
  | 'UPGRADE'
  | 'PME'
  | 'PAP';

const sectorOptions: Array<{ value: SectorKey; label: string; contacts: string }> = [
  { value: 'COMERCIAL_INTERNO', label: 'Comercial interno', contacts: 'Brendo Darlan' },
  { value: 'CRM', label: 'CRM', contacts: 'CRM' },
  { value: 'REVENDA', label: 'Revenda', contacts: 'Evelyn Joice Carneiro' },
  { value: 'ASR', label: 'ASR', contacts: 'Dennis' },
  { value: 'MUNDIALE', label: 'Mundiale', contacts: 'Brendo Darlan Geovanna' },
  { value: 'UPGRADE', label: 'Upgrade', contacts: 'Brendo Gleisson' },
  { value: 'PME', label: 'PME', contacts: 'Ana Daiana Luiz' },
  { value: 'PAP', label: 'PAP', contacts: 'Karen Safyra Rosana Ferreira' },
];

function onlyDigits(value: string) {
  return value.replace(/\D/g, '');
}

function extractOs(rawServiceInfo: string, rawTechnicianMessage = '') {
  const combined = `${rawServiceInfo}\n${rawTechnicianMessage}`;
  const patterns = [
    /N[º°o]?\s*[.:]?\s*OS\s*[.:]?\s*([\d.\-/\s]{6,})/i, // "Nº OS: 010..."
    /\bOS\s*[nN][º°o]?\s*[.:]?\s*([\d.\-/\s]{6,})/i, // "OS nº 010..."
    /ordem\s+de\s+servi[çc]o[^\d]{0,30}?([\d.\-/\s]{6,})/i, // "ordem de serviço ... número 010..."
    /\b(\d[\d.\-/\s]{10,}\d)\b/, // fallback: sequência longa de dígitos
  ];

  for (const pattern of patterns) {
    const digits = onlyDigits(combined.match(pattern)?.[1] ?? '');
    if (digits.length >= 6) return digits;
  }

  return '';
}

function cleanName(name: string) {
  return name
    .replace(/\(\d+\)/g, '') // remove código entre parênteses
    .replace(/\b\d{6,}\b/g, '') // remove sequências longas (OS/código colados)
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseClient(rawServiceInfo: string): { code: string; name: string } {
  const text = rawServiceInfo.trim();
  if (!text) return { code: '', name: '' };

  // 1) Código entre parênteses: "(292604) NOME DO CLIENTE"
  const paren = text.match(/\((\d+)\)\s*([^\n|]+)/);
  if (paren) {
    return { code: paren[1], name: cleanName(paren[2]) };
  }

  // 2) Formato com barra: "... | NOME" (ou "| CÓDIGO NOME")
  const pipeIndex = text.indexOf('|');
  if (pipeIndex >= 0) {
    const afterPipe = text.slice(pipeIndex + 1).trim();
    if (afterPipe) {
      const withCode = afterPipe.match(/^(\d{1,11})\s+(.+)$/);
      if (withCode) return { code: withCode[1], name: cleanName(withCode[2]) };
      return { code: '', name: cleanName(afterPipe) };
    }
  }

  // 3) Formato colunar: "CÓDIGO  NOME  Nº OS"
  // 3a) Linha única ancorada (código curto + nome + OS longa), com TAB ou espaços
  const single = text.match(/^(\d{1,11})[\t ]+(.+?)[\t ]+\d[\d.\-/\s]{10,}\d\s*$/);
  if (single) {
    return { code: single[1], name: cleanName(single[2]) };
  }

  // 3b) Demais casos colunares (TAB de preferência; senão 2+ espaços)
  const tokens = (text.includes('\t') ? text.split('\t') : text.split(/\s{2,}/))
    .map((token) => token.trim())
    .filter(Boolean);

  if (tokens.length >= 2) {
    let code = '';
    let name = '';

    for (const token of tokens) {
      const digits = onlyDigits(token);
      const hasLetters = /[A-Za-zÀ-ÿ]/.test(token);

      if (hasLetters && !name) {
        name = cleanName(token);
      } else if (!hasLetters && digits.length >= 1 && digits.length < 12 && !code) {
        code = digits; // código curto (a OS tem 12+ dígitos e é ignorada aqui)
      }
    }

    if (name || code) return { code, name };
  }

  return { code: '', name: '' };
}

function extractClient(rawServiceInfo: string) {
  const { code, name } = parseClient(rawServiceInfo);
  if (code && name) return `(${code}) ${name}`;
  return name;
}

function extractClientCode(rawServiceInfo: string) {
  return parseClient(rawServiceInfo).code;
}

function extractClientName(rawServiceInfo: string) {
  return parseClient(rawServiceInfo).name;
}

function buildSpreadsheetText(params: {
  closureDate: string;
  clientCode: string;
  clientName: string;
  osNumber: string;
  regional: Regional;
  agent: ClosureAgent;
}) {
  return [
    formatDateKeyBR(params.closureDate),
    params.clientCode,
    params.clientName,
    params.osNumber,
    params.regional,
    agentLabels[params.agent],
  ].join('\t');
}

function extractReason(rawTechnicianMessage: string) {
  const compact = rawTechnicianMessage.replace(/\s+/g, ' ').trim();
  if (!compact) return '';

  const technicianMatch = compact.match(/pelo técnico\s+(.+)$/i);
  if (technicianMatch?.[1]) {
    return technicianMatch[1].trim();
  }

  return compact;
}

function buildClosureText(params: {
  osNumber: string;
  client: string;
  reason: string;
  type: ClosureType;
  contacts: string;
}) {
  const typeLabel = params.type === 'DELIVERY' ? 'Delivery' : 'Field';

  return [
    `❌Encerramento OS ${typeLabel}.`,
    `Cliente: ${params.client || 'Não identificado'}`,
    `N° OS: ${params.osNumber || 'Não identificado'}`,
    `Motivo: ${params.reason || 'Não informado'}`,
    '',
    params.contacts,
  ].join('\n');
}

function buildAnticipationText(
  regional: Regional,
  items: Array<{ client: string; osNumber: string }>
) {
  const lines = [`*ANTECIPAÇÃO ${regional}*`, ''];

  items.forEach((item, index) => {
    lines.push(`Cliente: ${item.client || 'Não identificado'}`);
    lines.push(`O.S. Nº ${item.osNumber || 'Não identificado'}`);

    if (index < items.length - 1) {
      lines.push('');
      lines.push('');
    }
  });

  return lines.join('\n').trim();
}

function buildNonconformityText(params: {
  client: string;
  osNumber: string;
  regional: Regional;
  sector: string;
  error: string;
}) {
  return [
    `CLIENTE: ${params.client || 'Não identificado'}`,
    `O.S.: ${params.osNumber || 'Não identificado'}`,
    `REGIONAL: ${params.regional}`,
    `SETOR QUE ABRIU A O.S.: ${params.sector}`,
    `ERRO ENCONTRADO: ${params.error || 'Não informado'}`,
  ].join('\n');
}

type ClosurePanelProps = {
  initialCounts: ClosureCounts;
  monthLabel: string;
  todayDateKey: string;
  defaultRegional: Regional;
  /** Regionais do banco (vindas do Hubsoft e do cadastro), para os selects. */
  regionals: Regional[];
  // Operacional não tem regional própria: a padrão vem do select do quadro.
  followBoardRegional?: boolean;
};

export function ClosurePanel({
  initialCounts,
  monthLabel,
  todayDateKey,
  defaultRegional,
  followBoardRegional = false,
  regionals,
}: ClosurePanelProps) {
  const [boardRegionalView] = useStoredState(
    REGIONAL_VIEW_STORAGE_KEY,
    DEFAULT_REGIONAL_VIEW,
    parseRegionalView
  );
  const initialRegional =
    followBoardRegional && boardRegionalView !== 'ALL' ? boardRegionalView : defaultRegional;
  const regionalOptions = Array.from(new Set([...regionals, defaultRegional, initialRegional])).sort(
    (a, b) => a.localeCompare(b, 'pt-BR')
  );

  const [activeTab, setActiveTab] = useState<ToolTab>('CLOSURE');

  const [serviceInfo, setServiceInfo] = useState('');
  const [technicianMessage, setTechnicianMessage] = useState('');
  const [sector, setSector] = useState<SectorKey>('COMERCIAL_INTERNO');
  const [closureType, setClosureType] = useState<ClosureType>('DELIVERY');
  const [generatedText, setGeneratedText] = useState('');
  const [copyFeedback, setCopyFeedback] = useState<Feedback>(null);

  const [closureDate, setClosureDate] = useState(todayDateKey);
  const [closureAgent, setClosureAgent] = useState<ClosureAgent>(ClosureAgent.RYAN);
  // null = ainda não escolhida aqui: segue a regional padrão.
  const [closureRegionalChoice, setClosureRegional] = useState<Regional | null>(null);
  const closureRegional = closureRegionalChoice ?? initialRegional;
  const [registerFeedback, setRegisterFeedback] = useState<Feedback>(null);
  const [agentCounts, setAgentCounts] = useState<ClosureCounts>(initialCounts);
  const [isRegistering, startRegister] = useTransition();

  const [anticipationRegionalChoice, setAnticipationRegional] = useState<Regional | null>(null);
  const anticipationRegional = anticipationRegionalChoice ?? initialRegional;
  const [anticipationInput, setAnticipationInput] = useState('');
  const [anticipationItems, setAnticipationItems] = useState<
    Array<{ client: string; osNumber: string }>
  >([]);
  const [anticipationFeedback, setAnticipationFeedback] = useState<Feedback>(null);

  const [nonconformityServiceInfo, setNonconformityServiceInfo] = useState('');
  const [nonconformityRegionalChoice, setNonconformityRegional] = useState<Regional | null>(null);
  const nonconformityRegional = nonconformityRegionalChoice ?? initialRegional;
  const [nonconformitySector, setNonconformitySector] = useState<SectorKey>('CRM');
  const [nonconformityError, setNonconformityError] = useState('');
  const [nonconformityText, setNonconformityText] = useState('');
  const [nonconformityFeedback, setNonconformityFeedback] = useState<Feedback>(null);

  const parsedClosure = useMemo(() => {
    const osNumber = extractOs(serviceInfo, technicianMessage);
    const client = extractClient(serviceInfo);
    const reason = extractReason(technicianMessage);
    const selectedSector = sectorOptions.find((option) => option.value === sector);

    return {
      osNumber,
      client,
      reason,
      contacts: selectedSector?.contacts ?? '',
    };
  }, [sector, serviceInfo, technicianMessage]);

  const parsedAnticipationItems = useMemo(
    () =>
      anticipationInput
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({
          client: extractClient(line),
          osNumber: extractOs(line),
        }))
        .filter((item) => item.client || item.osNumber),
    [anticipationInput]
  );

  const parsedNonconformity = useMemo(
    () => ({
      osNumber: extractOs(nonconformityServiceInfo),
      client: extractClient(nonconformityServiceInfo),
      sectorLabel:
        sectorOptions.find((option) => option.value === nonconformitySector)?.label ?? '',
    }),
    [nonconformitySector, nonconformityServiceInfo]
  );

  const anticipationText = useMemo(
    () => buildAnticipationText(anticipationRegional, anticipationItems),
    [anticipationItems, anticipationRegional]
  );

  const spreadsheetParts = useMemo(
    () => ({
      clientCode: extractClientCode(serviceInfo),
      clientName: extractClientName(serviceInfo),
      osNumber: parsedClosure.osNumber,
    }),
    [parsedClosure.osNumber, serviceInfo]
  );

  const spreadsheetText = useMemo(
    () =>
      buildSpreadsheetText({
        closureDate,
        clientCode: spreadsheetParts.clientCode,
        clientName: spreadsheetParts.clientName,
        osNumber: spreadsheetParts.osNumber,
        regional: closureRegional,
        agent: closureAgent,
      }),
    [closureAgent, closureDate, closureRegional, spreadsheetParts]
  );

  const feedbackTimers = useRef<number[]>([]);

  useEffect(() => {
    const timers = feedbackTimers.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  function clearFeedback(setter: (value: Feedback) => void, delay = 2000) {
    const timer = window.setTimeout(() => setter(null), delay);
    feedbackTimers.current.push(timer);
  }

  function handleGenerateClosure() {
    setGeneratedText(
      buildClosureText({
        osNumber: parsedClosure.osNumber,
        client: parsedClosure.client,
        reason: parsedClosure.reason,
        type: closureType,
        contacts: parsedClosure.contacts,
      })
    );
    setCopyFeedback(null);
  }

  async function handleCopy(text: string, setter: (value: Feedback) => void) {
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      setter({ text: 'Texto copiado!', tone: 'ok' });
      clearFeedback(setter);
    } catch {
      setter({ text: 'Não foi possível copiar.', tone: 'error' });
      clearFeedback(setter, 2500);
    }
  }

  function handleRegisterClosure() {
    if (!closureDate) {
      setRegisterFeedback({ text: 'Informe a data do encerramento.', tone: 'error' });
      clearFeedback(setRegisterFeedback, 2500);
      return;
    }

    // Sem nada identificável o registro só inflaria a contagem do mês.
    if (
      !spreadsheetParts.clientCode &&
      !spreadsheetParts.clientName &&
      !spreadsheetParts.osNumber
    ) {
      setRegisterFeedback({
        text: 'Cole os dados da OS/cliente no campo acima antes de registrar.',
        tone: 'error',
      });
      clearFeedback(setRegisterFeedback, 3500);
      return;
    }

    startRegister(async () => {
      try {
        const summary = await registerClosure({
          agent: closureAgent,
          regional: closureRegional,
          closureDate,
          clientCode: spreadsheetParts.clientCode,
          clientName: spreadsheetParts.clientName,
          osNumber: spreadsheetParts.osNumber,
        });
        setAgentCounts(summary.counts);

        try {
          await navigator.clipboard.writeText(spreadsheetText);
          setRegisterFeedback({ text: 'Encerramento registrado e texto copiado!', tone: 'ok' });
        } catch {
          setRegisterFeedback({ text: 'Registrado! (não foi possível copiar o texto)', tone: 'ok' });
        }
        clearFeedback(setRegisterFeedback, 3000);
      } catch {
        // Em produção o Next não repassa a mensagem do servidor; texto fixo.
        setRegisterFeedback({ text: 'Não foi possível registrar. Tente novamente.', tone: 'error' });
        clearFeedback(setRegisterFeedback, 3000);
      }
    });
  }

  function handleAddAnticipation() {
    if (parsedAnticipationItems.length === 0) return;

    setAnticipationItems((current) => [...current, ...parsedAnticipationItems]);
    setAnticipationInput('');
    const count = parsedAnticipationItems.length;
    setAnticipationFeedback({
      text: count === 1 ? 'Cliente adicionado!' : `${count} clientes adicionados!`,
      tone: 'ok',
    });
    clearFeedback(setAnticipationFeedback);
  }

  function handleClearAnticipation() {
    setAnticipationItems([]);
    setAnticipationInput('');
    setAnticipationFeedback(null);
  }

  function handleGenerateNonconformity() {
    setNonconformityText(
      buildNonconformityText({
        client: parsedNonconformity.client,
        osNumber: parsedNonconformity.osNumber,
        regional: nonconformityRegional,
        sector: parsedNonconformity.sectorLabel,
        error: nonconformityError.trim(),
      })
    );
    setNonconformityFeedback(null);
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div>
        <h2 className="text-2xl font-bold text-ink">Central de Textos</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Gere rapidamente textos operacionais de encerramento, antecipação e inconformidade.
        </p>
      </div>

      <div className="flex w-fit gap-1 rounded-card border border-line bg-surface p-1">
        {[
          { key: 'CLOSURE' as const, label: 'Encerramento' },
          { key: 'ANTICIPATION' as const, label: 'Antecipação' },
          { key: 'NONCONFORMITY' as const, label: 'Inconformidade' },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`rounded-control px-4 py-2 text-sm font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.98] ${
              activeTab === tab.key
                ? 'bg-brand text-white shadow-card'
                : 'text-ink-muted hover:bg-surface-raised hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'CLOSURE' && (
        <div className="flex flex-col gap-6">
          <MonthlyClosureCounter monthLabel={monthLabel} counts={agentCounts} />

          <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
          <section className="rounded-panel border border-line bg-surface p-5">
            <div className="grid gap-4">
              <div>
                <label
                  htmlFor="closure-service-info"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Dados da OS e cliente
                </label>
                <textarea
                  id="closure-service-info"
                  value={serviceInfo}
                  onChange={(e) => setServiceInfo(e.target.value)}
                  placeholder="N° OS: 010626070163839586 | (292604) GUILHERME HENRIQUE BARBOSA"
                  className="min-h-28 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
                />
              </div>

              <div>
                <label
                  htmlFor="closure-technician-message"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Mensagem do técnico
                </label>
                <textarea
                  id="closure-technician-message"
                  value={technicianMessage}
                  onChange={(e) => setTechnicianMessage(e.target.value)}
                  placeholder="A ordem de serviço de número 010626070163839586..."
                  className="min-h-40 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label
                    htmlFor="closure-sector"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Setor responsável
                  </label>
                  <select
                    id="closure-sector"
                    value={sector}
                    onChange={(e) => setSector(e.target.value as SectorKey)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    {sectorOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="closure-type"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Tipo de encerramento
                  </label>
                  <select
                    id="closure-type"
                    value={closureType}
                    onChange={(e) => setClosureType(e.target.value as ClosureType)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="DELIVERY">Delivery</option>
                    <option value="FIELD">Field</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={handleGenerateClosure}>Gerar texto</Button>
                <Button
                  variant="outline"
                  onClick={() => handleCopy(generatedText, setCopyFeedback)}
                  disabled={!generatedText}
                >
                  Copiar
                </Button>
                <FeedbackText feedback={copyFeedback} />
              </div>
            </div>
          </section>

          <section className="rounded-panel border border-line bg-surface p-5">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
              Prévia
            </h3>

            <div className="mt-4 grid gap-3 rounded-card border border-line bg-canvas p-4 text-sm">
              <InfoRow label="Cliente" value={parsedClosure.client || '—'} />
              <InfoRow label="N° OS" value={parsedClosure.osNumber || '—'} />
              <InfoRow label="Motivo" value={parsedClosure.reason || '—'} />
              <InfoRow
                label="Setor"
                value={sectorOptions.find((option) => option.value === sector)?.label || '—'}
              />
              <InfoRow label="Responsáveis" value={parsedClosure.contacts || '—'} />
            </div>

            <div className="mt-4">
              <label
                htmlFor="closure-final-text"
                className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
              >
                Texto final
              </label>
              <textarea
                id="closure-final-text"
                readOnly
                value={generatedText}
                placeholder="O texto gerado vai aparecer aqui."
                className="min-h-72 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none"
              />
            </div>
          </section>
          </div>

          <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
            <section className="rounded-panel border border-line bg-surface p-5">
              <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                Registro para planilha
              </h3>
              <p className="mt-1 text-xs text-ink-subtle">
                Usa os dados da OS/cliente acima. Preencha data, agente e regional e clique em
                registrar.
              </p>

              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <div>
                  <label
                    htmlFor="closure-date"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Data
                  </label>
                  <input
                    id="closure-date"
                    type="date"
                    value={closureDate}
                    onChange={(e) => setClosureDate(e.target.value)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  />
                </div>

                <div>
                  <label
                    htmlFor="closure-agent"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Agente
                  </label>
                  <select
                    id="closure-agent"
                    value={closureAgent}
                    onChange={(e) => setClosureAgent(e.target.value as ClosureAgent)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    {AGENT_VALUES.map((agent) => (
                      <option key={agent} value={agent}>
                        {agentLabels[agent]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="closure-regional"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Regional
                  </label>
                  <select
                    id="closure-regional"
                    value={closureRegional}
                    onChange={(e) => setClosureRegional(e.target.value as Regional)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    {regionalOptions.map((regional) => (
                      <option key={regional} value={regional}>
                        {regional}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button onClick={handleRegisterClosure} loading={isRegistering}>
                  Registrar encerramento
                </Button>
                <Button
                  variant="outline"
                  onClick={() => handleCopy(spreadsheetText, setRegisterFeedback)}
                >
                  Copiar sem registrar
                </Button>
                <FeedbackText feedback={registerFeedback} />
              </div>
            </section>

            <section className="rounded-panel border border-line bg-surface p-5">
              <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                Prévia da planilha
              </h3>

              <div className="mt-4 grid gap-3 rounded-card border border-line bg-canvas p-4 text-sm">
                <InfoRow label="Data" value={formatDateKeyBR(closureDate)} />
                <InfoRow label="Código" value={spreadsheetParts.clientCode || '—'} />
                <InfoRow label="Cliente" value={spreadsheetParts.clientName || '—'} />
                <InfoRow label="N° OS" value={spreadsheetParts.osNumber || '—'} />
                <InfoRow label="Regional" value={closureRegional} />
                <InfoRow label="Agente" value={agentLabels[closureAgent]} />
              </div>

              <div className="mt-4">
                <label
                  htmlFor="closure-spreadsheet-text"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Texto (separado por TAB) para colar na planilha
                </label>
                <textarea
                  id="closure-spreadsheet-text"
                  readOnly
                  value={spreadsheetText}
                  className="min-h-24 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none"
                />
              </div>
            </section>
          </div>
        </div>
      )}

      {activeTab === 'ANTICIPATION' && (
        <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
          <section className="rounded-panel border border-line bg-surface p-5">
            <div className="grid gap-4">
              <div>
                <label
                  htmlFor="anticipation-regional"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Regional
                </label>
                <select
                  id="anticipation-regional"
                  value={anticipationRegional}
                  onChange={(e) => setAnticipationRegional(e.target.value as Regional)}
                  className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                >
                  {regionalOptions.map((regional) => (
                    <option key={regional} value={regional}>
                      {regional}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="anticipation-input"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Dados do cliente e OS{' '}
                  <span className="lowercase tracking-normal text-ink-subtle">
                    (um cliente por linha)
                  </span>
                </label>
                <textarea
                  id="anticipation-input"
                  value={anticipationInput}
                  onChange={(e) => setAnticipationInput(e.target.value)}
                  placeholder={
                    'Um cliente por linha — cole vários de uma vez. Ex.:\n588672\tGIOVANNA OLIVEIRA SOUSA SILVA\t010626112225235402\n93651\tFRANCISCO IUBERNON RODRIGUES\t010626180101155098'
                  }
                  className="min-h-32 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="rounded-card border border-line bg-canvas p-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-ink-subtle">
                    Detectados
                  </span>
                  <span className="text-xs text-ink-muted">
                    {parsedAnticipationItems.length}{' '}
                    {parsedAnticipationItems.length === 1 ? 'cliente' : 'clientes'}
                  </span>
                </div>
                {parsedAnticipationItems.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-subtle">
                    Cole um ou mais clientes (um por linha).
                  </p>
                ) : (
                  <ul className="mt-2 grid max-h-48 gap-1.5 overflow-y-auto pr-1">
                    {parsedAnticipationItems.map((item, index) => (
                      <li key={index} className="flex items-center gap-2 text-sm">
                        <span className="w-5 shrink-0 text-xs text-ink-subtle">{index + 1}.</span>
                        <span className="min-w-0 truncate text-ink">
                          {item.client || 'Sem cliente'}
                        </span>
                        <span className="ml-auto shrink-0 text-xs text-ink-muted">
                          OS {item.osNumber || '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  onClick={handleAddAnticipation}
                  disabled={parsedAnticipationItems.length === 0}
                >
                  {parsedAnticipationItems.length > 1
                    ? `Adicionar ${parsedAnticipationItems.length} à lista`
                    : 'Adicionar à lista'}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => handleCopy(anticipationText, setAnticipationFeedback)}
                  disabled={anticipationItems.length === 0}
                >
                  Copiar
                </Button>
                <Button
                  variant="danger"
                  onClick={handleClearAnticipation}
                  disabled={anticipationItems.length === 0 && !anticipationInput}
                >
                  Limpar
                </Button>
                <FeedbackText feedback={anticipationFeedback} />
              </div>
            </div>
          </section>

          <section className="rounded-panel border border-line bg-surface p-5">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
              Texto acumulado
            </h3>

            {anticipationItems.length > 0 && (
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-ink-subtle">
                    Na lista
                  </span>
                  <span className="text-xs text-ink-muted">
                    {anticipationItems.length}{' '}
                    {anticipationItems.length === 1 ? 'cliente' : 'clientes'}
                  </span>
                </div>
                <ul className="grid max-h-64 gap-2 overflow-y-auto pr-1">
                  {anticipationItems.map((item, index) => (
                    <li
                      key={index}
                      className="flex items-center justify-between gap-3 rounded-control border border-line bg-canvas px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 truncate text-ink">
                        {item.client || 'Sem cliente'} · OS {item.osNumber || '—'}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setAnticipationItems((current) =>
                            current.filter((_, itemIndex) => itemIndex !== index)
                          )
                        }
                        className="shrink-0 text-ink-subtle transition-colors hover:text-danger"
                        aria-label={`Remover ${item.client || 'item'}`}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-4">
              <textarea
                readOnly
                value={anticipationText}
                placeholder="As antecipações adicionadas vão aparecer aqui."
                className="min-h-96 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none"
              />
            </div>
          </section>
        </div>
      )}

      {activeTab === 'NONCONFORMITY' && (
        <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
          <section className="rounded-panel border border-line bg-surface p-5">
            <div className="grid gap-4">
              <div>
                <label
                  htmlFor="nonconformity-service-info"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Dados da OS e cliente
                </label>
                <textarea
                  id="nonconformity-service-info"
                  value={nonconformityServiceInfo}
                  onChange={(e) => setNonconformityServiceInfo(e.target.value)}
                  placeholder="N° OS: 010626112204041849 | (592124) MARIANA CASTILHO DE FREITAS"
                  className="min-h-28 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label
                    htmlFor="nonconformity-regional"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Regional
                  </label>
                  <select
                    id="nonconformity-regional"
                    value={nonconformityRegional}
                    onChange={(e) => setNonconformityRegional(e.target.value as Regional)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    {regionalOptions.map((regional) => (
                      <option key={regional} value={regional}>
                        {regional}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="nonconformity-sector"
                    className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                  >
                    Setor que abriu a O.S.
                  </label>
                  <select
                    id="nonconformity-sector"
                    value={nonconformitySector}
                    onChange={(e) => setNonconformitySector(e.target.value as SectorKey)}
                    className="w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  >
                    {sectorOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="nonconformity-error"
                  className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
                >
                  Erro encontrado
                </label>
                <textarea
                  id="nonconformity-error"
                  value={nonconformityError}
                  onChange={(e) => setNonconformityError(e.target.value)}
                  placeholder="O.S. foi aberta no dia 22/04 às 20:40, com agendamento na carga do técnico para o mesmo dia."
                  className="min-h-36 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={handleGenerateNonconformity}>Gerar texto</Button>
                <Button
                  variant="outline"
                  onClick={() => handleCopy(nonconformityText, setNonconformityFeedback)}
                  disabled={!nonconformityText}
                >
                  Copiar
                </Button>
                <FeedbackText feedback={nonconformityFeedback} />
              </div>
            </div>
          </section>

          <section className="rounded-panel border border-line bg-surface p-5">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
              Prévia
            </h3>

            <div className="mt-4 grid gap-3 rounded-card border border-line bg-canvas p-4 text-sm">
              <InfoRow label="Cliente" value={parsedNonconformity.client || '—'} />
              <InfoRow label="O.S." value={parsedNonconformity.osNumber || '—'} />
              <InfoRow label="Regional" value={nonconformityRegional} />
              <InfoRow label="Setor" value={parsedNonconformity.sectorLabel || '—'} />
              <InfoRow label="Erro encontrado" value={nonconformityError || '—'} />
            </div>

            <div className="mt-4">
              <label
                htmlFor="nonconformity-final-text"
                className="mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle"
              >
                Texto final
              </label>
              <textarea
                id="nonconformity-final-text"
                readOnly
                value={nonconformityText}
                placeholder="O texto da inconformidade vai aparecer aqui."
                className="min-h-72 w-full rounded-card border border-line-strong bg-canvas px-4 py-3 text-sm text-ink placeholder-ink-subtle focus:outline-none"
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function FeedbackText({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;

  return (
    <span
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      className={`animate-fade-in text-sm ${feedback.tone === 'error' ? 'text-danger' : 'text-ok'}`}
    >
      {feedback.text}
    </span>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-[11px] uppercase tracking-wider text-ink-subtle">{label}</span>
      <p className="mt-1 wrap-break-word text-sm text-ink">{value}</p>
    </div>
  );
}

function MonthlyClosureCounter({
  monthLabel,
  counts,
}: {
  monthLabel: string;
  counts: ClosureCounts;
}) {
  return (
    <section className="rounded-panel border border-line bg-surface p-5">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
          OS encerradas no mês
        </h3>
        <span className="text-xs capitalize text-ink-subtle">{monthLabel}</span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {AGENT_VALUES.map((agent) => (
          <div
            key={agent}
            className="rounded-card border border-line bg-canvas px-4 py-3 text-center"
          >
            <p className="text-2xl font-bold text-ink">{counts[agent] ?? 0}</p>
            <p className="mt-0.5 text-xs text-ink-muted">{agentLabels[agent]}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
