/*
 * Sincroniza o banco com o JSON do coletor uma vez (sem subir o ISP).
 *   DATABASE_URL="postgresql://..." npx tsx prisma/scripts/sincronizar-hubsoft.ts
 * Use HUBSOFT_JSON_PATH para apontar outro arquivo.
 */
import { getHubsoftPaths, syncHubsoftFromFile } from '@/lib/hubsoftSync';
import { prisma } from '@/lib/prisma';

async function main() {
  console.log(`Lendo ${getHubsoftPaths().jsonPath}...`);
  const result = await syncHubsoftFromFile({ force: true });
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
