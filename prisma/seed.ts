import { PrismaClient, Role, TechnicianType } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Iniciando seed...');

  // Limpar dados existentes
  await prisma.technician.deleteMany();
  await prisma.city.deleteMany();
  await prisma.user.deleteMany();

  // Criar usuários
  const hashedPassword = await bcrypt.hash('admin123', 10);

  await prisma.user.createMany({
    data: [
      {
        email: 'supervisor.df02@isp.com',
        password: hashedPassword,
        name: 'Supervisor DF02',
        role: Role.SUPERVISOR,
        regional: 'DF02',
      },
      {
        email: 'supervisor.df03@isp.com',
        password: hashedPassword,
        name: 'Supervisor DF03',
        role: Role.SUPERVISOR,
        regional: 'DF03',
      },
      // Um login operacional só, compartilhado pela equipe: ele vê DF02 e DF03
      // e troca a regional no select do quadro. A coluna `regional` é
      // obrigatória no banco, mas não restringe nada para o operacional.
      {
        email: 'operacional@isp.com',
        password: hashedPassword,
        name: 'Operacional',
        role: Role.OPERATIONAL,
        regional: 'DF03',
      },
    ],
  });

  // Criar cidades para DF02
  await prisma.city.createMany({
    data: [
      { name: 'Brasília', regional: 'DF02', order: 0 },
      { name: 'Taguatinga', regional: 'DF02', order: 1 },
      { name: 'Ceilândia', regional: 'DF02', order: 2 },
      { name: 'Samambaia', regional: 'DF02', order: 3 },
      { name: 'Águas Claras', regional: 'DF02', order: 4 },
    ],
  });

  // Criar cidades para DF03
  await prisma.city.createMany({
    data: [
      { name: 'Gama', regional: 'DF03', order: 0 },
      { name: 'Santa Maria', regional: 'DF03', order: 1 },
      { name: 'Recanto das Emas', regional: 'DF03', order: 2 },
      { name: 'Riacho Fundo', regional: 'DF03', order: 3 },
      { name: 'Núcleo Bandeirante', regional: 'DF03', order: 4 },
    ],
  });

  // Buscar cidades criadas
  const brasilia = await prisma.city.findFirst({ where: { name: 'Brasília' } });
  const taguatinga = await prisma.city.findFirst({ where: { name: 'Taguatinga' } });
  const ceilandia = await prisma.city.findFirst({ where: { name: 'Ceilândia' } });
  const gama = await prisma.city.findFirst({ where: { name: 'Gama' } });
  const santaMaria = await prisma.city.findFirst({ where: { name: 'Santa Maria' } });

  // Criar técnicos de exemplo - DF02
  await prisma.technician.createMany({
    data: [
      {
        code: '501',
        name: 'Carlos Silva',
        type: TechnicianType.CLT,
        regional: 'DF02',
        cityId: brasilia?.id,
        osLimit: 12,
      },
      {
        code: '502',
        name: 'Ana Souza',
        type: TechnicianType.CLT,
        regional: 'DF02',
        cityId: brasilia?.id,
        osLimit: 10,
      },
      {
        code: '503',
        name: 'Pedro Lima',
        type: TechnicianType.TER,
        regional: 'DF02',
        cityId: taguatinga?.id,
        osLimit: 8,
      },
      {
        code: '504',
        name: 'Lucas Alves',
        type: TechnicianType.CLT,
        regional: 'DF02',
        cityId: taguatinga?.id,
        osLimit: 10,
      },
      {
        code: '505',
        name: 'Maria Ferreira',
        type: TechnicianType.TER,
        regional: 'DF02',
        cityId: ceilandia?.id,
        osLimit: 8,
      },
    ],
  });

  // Criar técnicos de exemplo - DF03
  await prisma.technician.createMany({
    data: [
      {
        code: '601',
        name: 'João Oliveira',
        type: TechnicianType.CLT,
        regional: 'DF03',
        cityId: gama?.id,
        osLimit: 12,
      },
      {
        code: '602',
        name: 'Fernanda Costa',
        type: TechnicianType.TER,
        regional: 'DF03',
        cityId: santaMaria?.id,
        osLimit: 8,
      },
    ],
  });

  console.log('✅ Seed concluído!');
  console.log('\n📋 Usuários criados:');
  console.log('  supervisor.df02@isp.com / admin123 (Supervisor DF02)');
  console.log('  supervisor.df03@isp.com / admin123 (Supervisor DF03)');
  console.log('  operacional@isp.com / admin123 (Operacional: DF02 e DF03)');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
