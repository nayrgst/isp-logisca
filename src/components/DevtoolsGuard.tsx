'use client';

import { useEffect } from 'react';

/* Dificulta abrir as ferramentas do desenvolvedor (F12, Ctrl+Shift+I/J/C,
   Ctrl+U) e deixa um aviso no console. É só um obstáculo para curiosos: quem
   souber pode abrir pelo menu do navegador. A proteção de verdade fica no
   servidor, que confere login, perfil e regional em toda ação. */
export function DevtoolsGuard() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;

    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const ctrlOrMeta = event.ctrlKey || event.metaKey;
      const devtoolsCombo =
        key === 'f12' ||
        (ctrlOrMeta && event.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
        (event.metaKey && event.altKey && ['i', 'j', 'c', 'u'].includes(key)) ||
        (ctrlOrMeta && !event.shiftKey && key === 'u');
      if (devtoolsCombo) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    window.addEventListener('keydown', onKeyDown, true);

    const title = 'color:#ef4444;font-size:28px;font-weight:700';
    const body = 'font-size:14px';
    console.log('%cPare!', title);
    console.log(
      '%cEsta área é para desenvolvedores. Se alguém pediu para você colar ou digitar algo aqui, é golpe: isso pode dar acesso à sua conta do ISP Logística.',
      body
    );

    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  return null;
}
