import { createHash } from 'crypto';
import { NextAuthOptions } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { assertLoginAllowed, clearLoginFailures, clientIp, LoginLockedError, recordLoginFailure } from '@/lib/loginThrottle';
import { audit } from '@/lib/audit';
import type { Role } from '@prisma/client';
import type { Regional } from '@/lib/regional';

type AuthUser = {
  id: string;
  role: Role;
  regional: Regional;
  passwordStamp: string;
};

function isAuthUser(user: unknown): user is AuthUser {
  if (!user || typeof user !== 'object') return false;
  const candidate = user as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.role === 'string' &&
    typeof candidate.regional === 'string' &&
    typeof candidate.passwordStamp === 'string'
  );
}

const SESSION_RECHECK_MS = 5 * 60 * 1000;

// Só uma impressão do hash vai no token (que já é criptografado): o bastante
// para perceber que a senha mudou sem carregar o hash bcrypt para o cookie.
function hashPassword(passwordHash: string) {
  return createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

// Sem `role`/`id` o proxy manda para o login e requireSessionUser recusa.
function revokeToken(token: JWT): JWT {
  return { revoked: true, iat: token.iat, exp: token.exp, jti: token.jti };
}

export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  session: { strategy: 'jwt' },
  pages: { signIn: '/login' },
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Senha', type: 'password' },
      },
      async authorize(credentials, req) {
        // Espaços não contam: quem cola o login/senha costuma levar um espaço
        // junto (no começo, no fim ou no meio) e o acesso era negado.
        const email = credentials?.email?.replace(/\s+/g, '');
        const password = credentials?.password?.replace(/\s+/g, '');
        if (!email || !password) return null;

        // Bloqueado por excesso de tentativas: recusa antes até de conferir a senha.
        const ip = clientIp(req?.headers);
        try {
          await assertLoginAllowed(email, ip);
        } catch (error) {
          if (error instanceof LoginLockedError) {
            await audit(
              { name: 'Desconhecido', email: email.includes('@') ? email.slice(0, 120) : null },
              { category: 'LOGIN', action: 'LOGIN_RECUSADO_BLOQUEIO', summary: 'Tentou entrar com o login bloqueado por excesso de tentativas', ip }
            );
          }
          throw error;
        }

        // Sem diferenciar maiúsculas: o celular costuma capitalizar a 1ª letra
        // do email e o login falhava com "Email ou senha inválidos".
        const user = await prisma.user.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
        });

        if (!user) {
          const locked = await recordLoginFailure(email, ip);
          // Só guarda o que foi digitado se parecer email: senha colada no
          // campo errado não pode parar no histórico.
          await audit(
            { name: 'Desconhecido', email: email.includes('@') ? email.slice(0, 120) : null },
            {
              category: 'LOGIN',
              action: 'LOGIN_EMAIL_DESCONHECIDO',
              summary: `Tentou entrar com um email que não existe${locked ? ' (login bloqueado por 15 min)' : ''}`,
              ip,
            }
          );
          return null;
        }
        const actor = { id: user.id, name: user.name, email: user.email, role: user.role };

        // Senha sem espaços; se não bater, tenta como foi digitada (senha antiga
        // cadastrada com espaço no meio continua valendo).
        const isValid =
          (await bcrypt.compare(password, user.password)) ||
          (password !== credentials!.password && (await bcrypt.compare(credentials!.password, user.password)));
        if (!isValid) {
          const locked = await recordLoginFailure(email, ip);
          await audit(actor, {
            category: 'LOGIN',
            action: locked ? 'LOGIN_BLOQUEADO' : 'LOGIN_SENHA_ERRADA',
            summary: locked ? 'Errou a senha várias vezes: login bloqueado por 15 min' : 'Errou a senha',
            regional: user.regional,
            ip,
          });
          return null;
        }
        await clearLoginFailures(email);
        await audit(actor, { category: 'LOGIN', action: 'LOGIN_OK', summary: 'Entrou no sistema', regional: user.regional, ip });

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          regional: user.regional,
          passwordStamp: hashPassword(user.password),
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (isAuthUser(user)) {
        token.role = user.role;
        token.regional = user.regional;
        token.id = user.id;
        token.passwordStamp = user.passwordStamp;
        token.checkedAt = Date.now();
        return token;
      }

      // O JWT vale 30 dias sem consultar o banco. Com um login operacional
      // compartilhado por várias pessoas, trocar a senha precisa derrubar
      // quem já estava logado, e usuário apagado não pode seguir entrando.
      // Por isso o token é conferido com o banco de tempos em tempos.
      if (typeof token.id !== 'string') return token;
      const checkedAt = typeof token.checkedAt === 'number' ? token.checkedAt : 0;
      if (Date.now() - checkedAt < SESSION_RECHECK_MS) return token;

      const current = await prisma.user.findUnique({
        where: { id: token.id },
        select: { name: true, email: true, role: true, regional: true, password: true },
      });

      if (!current || hashPassword(current.password) !== token.passwordStamp) {
        return revokeToken(token);
      }

      token.role = current.role;
      token.regional = current.regional;
      token.name = current.name;
      token.email = current.email;
      token.checkedAt = Date.now();
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const enrichedUser = session.user as typeof session.user & {
          role?: Role;
          regional?: Regional;
          id?: string;
        };
        if (typeof token.role === 'string') enrichedUser.role = token.role as Role;
        if (typeof token.regional === 'string') enrichedUser.regional = token.regional as Regional;
        if (typeof token.id === 'string') enrichedUser.id = token.id;
      }
      return session;
    },
  },
};
