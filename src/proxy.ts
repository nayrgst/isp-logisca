import { withAuth } from 'next-auth/middleware';
import { NextResponse } from 'next/server';

export default withAuth(
  function proxy(req) {
    const token = req.nextauth.token;
    const { pathname } = req.nextUrl;

    if (pathname.startsWith('/admin') && token?.role !== 'SUPERVISOR' && token?.role !== 'ADMIN') {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }

    return NextResponse.next();
  },
  {
    secret: process.env.NEXTAUTH_SECRET,
    pages: {
      signIn: '/login',
    },
    callbacks: {
      // Token revogado (senha trocada, usuário removido) não tem `role`.
      authorized: ({ token }) => typeof token?.role === 'string',
    },
  }
);

export const config = {
  matcher: ['/dashboard/:path*', '/admin/:path*', '/encerramento-os/:path*', '/bloqueio-carga/:path*', '/relatorios/:path*'],
};
