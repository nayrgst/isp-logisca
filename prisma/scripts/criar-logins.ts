/*
 * Cria (ou atualiza) os logins do ISP e sorteia senhas novas.
 *
 *   npm run logins:criar                          # todos: admin, operacional e um supervisor por regional
 *   npm run logins:criar -- supervisor.df01@isp.com   # só esse (ex.: senha esquecida)
 *   LOGINS_ARQUIVO=~/ISP-logins.txt npm run logins:criar   # grava num arquivo (permissão 600) em vez da tela
 *
 * Nenhuma senha fica no código nem no banco: o banco guarda só o hash (bcrypt).
 * As senhas aparecem UMA vez na tela; guarde num gerenciador de senhas.
 * Trocar a senha derruba as sessões abertas daquele login.
 */
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

// Regionais da tabela de cidades (src/lib/hubsoft/locations.ts).
const REGIONAIS = ['DF01', 'DF02', 'DF03', 'DF04', 'GO01', 'GO02', 'GO03', 'GO04', 'MT01', 'MT02'];

type Login = { email: string; name: string; role: Role; regional: string };

const LOGINS: Login[] = [
  { email: 'admin@isp.com', name: 'Admin', role: Role.ADMIN, regional: 'DF01' },
  { email: 'operacional@isp.com', name: 'Operacional', role: Role.OPERATIONAL, regional: 'DF03' },
  ...REGIONAIS.map((regional) => ({
    email: `supervisor.${regional.toLowerCase()}@isp.com`,
    name: `Supervisor ${regional}`,
    role: Role.SUPERVISOR,
    regional,
  })),
];

// Sem caracteres que se confundem ao ditar/digitar (0/O, 1/l/I).
const ALFABETO = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function gerarSenha() {
  const bloco = () => Array.from({ length: 4 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
  return `${bloco()}-${bloco()}-${bloco()}`;
}

const PAPEL: Record<Role, string> = {
  ADMIN: 'Admin (todas as regionais)',
  SUPERVISOR: 'Supervisor',
  OPERATIONAL: 'Operacional (todas, sem ausência/carga)',
};

async function main() {
  const prisma = new PrismaClient();
  const filtro = process.argv.slice(2).map((arg) => arg.trim().toLowerCase()).filter(Boolean);
  const alvos = filtro.length > 0 ? LOGINS.filter((login) => filtro.includes(login.email)) : LOGINS;
  if (alvos.length === 0) {
    console.error(`Nenhum login com esse email. Opções:\n  ${LOGINS.map((l) => l.email).join('\n  ')}`);
    process.exit(1);
  }

  const linhas: Array<{ papel: string; regional: string; email: string; senha: string }> = [];
  try {
    for (const login of alvos) {
      const senha = gerarSenha();
      const hash = await bcrypt.hash(senha, 10);
      await prisma.user.upsert({
        where: { email: login.email },
        create: { ...login, password: hash },
        update: { name: login.name, role: login.role, regional: login.regional, password: hash },
      });
      linhas.push({
        papel: PAPEL[login.role],
        regional: login.role === Role.SUPERVISOR ? login.regional : 'todas',
        email: login.email,
        senha,
      });
    }
  } finally {
    await prisma.$disconnect();
  }

  const arquivo = process.env.LOGINS_ARQUIVO?.trim();
  if (arquivo) {
    const largura = Math.max(...linhas.map((linha) => linha.email.length));
    const texto = [
      `Logins do ISP Logística — gerados em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`,
      'Endereço local: http://localhost:3000/login',
      'Guarde num gerenciador de senhas e apague este arquivo depois.',
      '',
      ...linhas.map(
        (linha) => `${linha.email.padEnd(largura)}  senha: ${linha.senha}   ${linha.papel}${linha.regional !== 'todas' ? ` ${linha.regional}` : ''}`
      ),
      '',
    ].join('\n');
    // Acrescenta (gerar um login só não apaga os outros do arquivo); só o dono lê.
    fs.appendFileSync(arquivo, texto, { mode: 0o600 });
    fs.chmodSync(arquivo, 0o600);
    console.log(`Senhas gravadas em ${arquivo} (permissão 600). Logins atualizados:`);
    for (const linha of linhas) console.log(`  ${linha.email}`);
    return;
  }

  console.log('\nLogins do ISP (as senhas aparecem só agora):\n');
  console.table(linhas);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
