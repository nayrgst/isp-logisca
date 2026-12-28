import { createHash, randomBytes } from 'crypto';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import type { HubsoftAccountView } from '@/lib/hubsoft/timeBlock';

/* A conta do Hubsoft do "Bloqueio de carga" fica presa ao navegador: o cookie
   guarda um código secreto e o banco só o hash dele. Outro computador, mesmo
   com o mesmo usuário do ISP, precisa entrar com a própria conta. */

const COOKIE = 'isp_hubsoft_conta';
const ONE_YEAR = 60 * 60 * 24 * 365;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Id da conta do Hubsoft deste navegador (ou null). */
export async function currentCredentialId(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token && /^[A-Za-z0-9_-]{40,}$/.test(token) ? hashToken(token) : null;
}

/** Cria um código novo para este navegador (só em Server Function). */
export async function newCredentialId(): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ONE_YEAR,
  });
  return hashToken(token);
}

export async function clearCredentialCookie() {
  (await cookies()).delete(COOKIE);
}

/** Conta do Hubsoft deste navegador, se for do usuário do ISP logado. */
export async function getDeviceCredential(userId: string) {
  const id = await currentCredentialId();
  if (!id) return null;
  return prisma.hubsoftDeviceCredential.findFirst({ where: { id, userId } });
}

export async function getDeviceAccount(userId: string): Promise<HubsoftAccountView | null> {
  const row = await getDeviceCredential(userId);
  if (!row) return null;
  return {
    email: row.hubsoftEmail,
    status: row.status as HubsoftAccountView['status'],
    error: row.error,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
  };
}
