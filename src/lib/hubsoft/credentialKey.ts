/* Chave PÚBLICA usada para guardar a senha do Hubsoft de cada usuário da
   página "Bloqueio de carga". Pode ficar no código: só serve para embaralhar.
   A chave privada, que desembaralha, fica só no notebook
   (~/.local/isp-logistica/hubsoft-credenciais.pem, ou HUBSOFT_CREDENTIAL_KEY_PATH);
   nem a Vercel nem o banco conseguem ler as senhas. */

export const HUBSOFT_CREDENTIAL_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAwMiyRYnIAx83xWhE3QaA
i58bcvNxkrK//Bs6yJBYkrkC8n4r7k2f1pSyFmK4BV/p5wFkEq/CKe+uNAFU+6qg
I9X6vx6Nojpp+shd1k7/vT9YkApXFFe3uZFoDc094P0hrlZ575YF9stRbYNzYiv8
F4m8nHcJuVzRmaWso4eI7vHBggSdLmfvGeceMloV8pEolaIgUGJuV+4bdLE/C2jh
FaDZ89Wm6wrDG+9afqnpwDU3vUgeNqfuRpNKLDKTSPTE9VeKU3fBYyUPpbTlPLRN
OL/71WH9et/AWkchYZdacObLUpLOkLXUhG2oIi7DLs+c8Gmta7mRCkpU91m1HY1a
wXwLVaIxhT+GcjyJLX4jAVhpgXiAVOodTdN3uL1ZuledA72AdzMnnIC86wUpzLm/
hLPCF9GIPo09i4R2hMiNEsHtYvv0d/ojB60484xCpILwfjLoTUaBOM93CWRTw1g7
eEPJ/jezsUm1qBHMU6WaUBzD+2NB8L+XpEuwQ3aXfBq9AgMBAAE=
-----END PUBLIC KEY-----
`;
