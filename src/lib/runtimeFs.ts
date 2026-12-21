/* fs e path obtidos em tempo de execução (Node ≥ 22.3).

   Com `import fs from 'fs'` + caminho dinâmico, o tracing do Next considera
   que o código pode ler QUALQUER arquivo do projeto e copia tudo para o pacote
   do servidor — inclusive a pasta do coletor, com os cookies da sessão do
   Hubsoft. Pegando os módulos por process.getBuiltinModule, o tracing não
   segue o acesso: o arquivo do coletor é lido do disco só em execução. */

type FsPromises = typeof import('fs/promises');
type PathModule = typeof import('path');

const getBuiltin = (id: string) =>
  (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule(id);

export const runtimeFs = getBuiltin('fs/promises') as FsPromises;
export const runtimePath = getBuiltin('path') as PathModule;
