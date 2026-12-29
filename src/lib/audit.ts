import { headers } from 'next/headers';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/* Histórico de auditoria: quem fez o quê e quando. Só o admin vê
   (/admin/historico). Registrar nunca derruba a ação do usuário: se o banco
   falhar aqui, a falha vai só para o log do servidor. Nunca registre senha. */

export const AUDIT_CATEGORIES = {
  LOGIN: 'Login',
  QUADRO: 'Quadro',
  CARGA: 'Carga',
  CADASTRO: 'Cadastro',
  BLOQUEIO: 'Bloqueio de carga',
  ENCERRAMENTO: 'Central de Textos',
  ADMIN: 'Admin',
} as const;

export type AuditCategory = keyof typeof AUDIT_CATEGORIES;

export type AuditActor = {
  id?: string | null;
  name?: string | null;
  email?: string | null;
  role?: string | null;
};

export type AuditEntry = {
  category: AuditCategory;
  action: string;
  summary: string;
  regional?: string | null;
  /** Conta do Hubsoft usada (bloqueio/desbloqueio de carga). */
  hubsoftAccount?: string | null;
  details?: Prisma.InputJsonValue;
  ip?: string | null;
};

/** Registros mais velhos que isto são apagados (aos poucos, ao gravar novos). */
const RETENTION_DAYS = 365;

async function requestIp(): Promise<string | null> {
  try {
    const h = await headers();
    const raw = h.get('x-forwarded-for') ?? h.get('x-real-ip');
    return raw?.split(',')[0]?.trim() || null;
  } catch {
    return null; // Fora de uma requisição (ex.: tarefa em segundo plano).
  }
}

export async function audit(actor: AuditActor | null, entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: actor?.id ?? null,
        userName: actor?.name?.trim() || actor?.email || 'Desconhecido',
        userEmail: actor?.email ?? null,
        userRole: actor?.role ?? null,
        category: entry.category,
        action: entry.action,
        summary: entry.summary.slice(0, 1000),
        regional: entry.regional ?? null,
        hubsoftAccount: entry.hubsoftAccount ?? null,
        ip: entry.ip !== undefined ? entry.ip : await requestIp(),
        details: entry.details,
      },
    });
    if (Math.random() < 0.01) {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
      await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
    }
  } catch (error) {
    console.error('[auditoria] Falha ao registrar:', error instanceof Error ? error.message : error);
  }
}

const OS_LABELS: Record<string, string> = {
  osField: 'Field',
  osDelivery: 'Delivery',
  osPickup: 'Retirada',
  osDoorRelease: 'Liberação de porta',
  osInternal: 'Interno',
  osCorrective: 'Corretiva',
};

export function osLabel(field: string) {
  return OS_LABELS[field] ?? field;
}

/** "29/12/2026" a partir de "2026-12-29"; vazio se não houver data. */
export function dayLabel(dateKey?: string | null) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  const [y, m, d] = dateKey.split('-');
  return ` (dia ${d}/${m}/${y})`;
}

export async function cityNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const list = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  if (list.length === 0) return new Map();
  const rows = await prisma.city
    .findMany({ where: { id: { in: list } }, select: { id: true, name: true } })
    .catch(() => []);
  return new Map(rows.map((row) => [row.id, row.name]));
}

export async function technicianNamesByHubsoftId(ids: number[]): Promise<string> {
  const rows = await prisma.technician
    .findMany({ where: { hubsoftId: { in: ids } }, select: { name: true } })
    .catch(() => []);
  return rows.map((row) => row.name).join(' + ') || ids.join(', ');
}
