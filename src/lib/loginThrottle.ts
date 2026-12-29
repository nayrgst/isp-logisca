import { createHash } from 'crypto';
import { prisma } from '@/lib/prisma';
import { LOGIN_LOCKED_MESSAGE } from '@/lib/loginMessages';

/* Freio contra quem tenta adivinhar senhas. Conta as falhas seguidas por email
   e por IP. O limite do IP é mais alto: um escritório inteiro costuma sair pelo
   mesmo IP. Os dois ficam guardados só como hash. */

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES_EMAIL = 5;
const MAX_FAILURES_IP = 20;

export class LoginLockedError extends Error {
  constructor() {
    super(LOGIN_LOCKED_MESSAGE);
    this.name = 'LoginLockedError';
  }
}

function keyFor(kind: 'email' | 'ip', value: string) {
  return `${kind}:${createHash('sha256').update(value.toLowerCase()).digest('hex')}`;
}

/** IP de quem chama. Na Vercel o primeiro valor do x-forwarded-for é o do cliente. */
export function clientIp(headers: Record<string, unknown> | undefined): string | null {
  const raw = headers?.['x-forwarded-for'] ?? headers?.['x-real-ip'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const first = value.split(',')[0]?.trim();
  return first || null;
}

function keysOf(email: string, ip: string | null) {
  const keys = [{ key: keyFor('email', email), max: MAX_FAILURES_EMAIL }];
  if (ip) keys.push({ key: keyFor('ip', ip), max: MAX_FAILURES_IP });
  return keys;
}

/** Lança LoginLockedError se o email ou o IP estiver bloqueado. */
export async function assertLoginAllowed(email: string, ip: string | null) {
  const now = new Date();
  const rows = await prisma.loginThrottle
    .findMany({ where: { key: { in: keysOf(email, ip).map((k) => k.key) } } })
    .catch(() => []); // Banco fora do ar não pode trancar todo mundo do lado de fora.
  if (rows.some((row) => row.lockedUntil && row.lockedUntil > now)) {
    throw new LoginLockedError();
  }
}

/** Registra a falha; devolve true se este erro acabou de bloquear o email ou o IP. */
export async function recordLoginFailure(email: string, ip: string | null): Promise<boolean> {
  const now = new Date();
  let lockedNow = false;
  for (const { key, max } of keysOf(email, ip)) {
    try {
      const row = await prisma.loginThrottle.findUnique({ where: { key } });
      const expired = !row || now.getTime() - row.windowStart.getTime() > WINDOW_MS;
      const failures = expired ? 1 : row.failures + 1;
      const data = {
        failures,
        windowStart: expired ? now : row.windowStart,
        lockedUntil: failures >= max ? new Date(now.getTime() + LOCK_MS) : row?.lockedUntil ?? null,
      };
      await prisma.loginThrottle.upsert({ where: { key }, create: { key, ...data }, update: data });
      if (failures === max) {
        lockedNow = true;
        console.warn(`[login] Bloqueio de ${LOCK_MS / 60000} min após ${max} falhas (${key.slice(0, 5)}…)`);
      }
    } catch (error) {
      console.error('[login] Falha ao registrar tentativa:', error instanceof Error ? error.message : error);
    }
  }
  return lockedNow;
}

/** Login certo zera o contador do email (o do IP segue, pois pode ser compartilhado). */
export async function clearLoginFailures(email: string) {
  await prisma.loginThrottle.deleteMany({ where: { key: keyFor('email', email) } }).catch(() => undefined);
}
