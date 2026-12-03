// Admins do painel (login por e-mail + senha). Roda no servidor, com o DATABASE_URL do Rastro:
//   set -a; . ~/rastro.env; set +a
//   npm run users -- add <email>      cria o admin ou troca a senha dele (a senha é pedida sem aparecer na tela);
//                                     também serve para aprovar como admin quem pediu acesso pelo Auth0
//   npm run users -- remove <email>   remove (as sessões dele caem em até 30 s)
//   npm run users -- list
// Com pelo menos um admin cadastrado, a senha única (HM_PASSWORD) deixa de abrir o painel.
import { setUser, removeUser, listUsers, normEmail, validEmail, MIN_PASSWORD } from '../lib/users.mjs';

const [cmd, emailArg] = process.argv.slice(2);
const email = normEmail(emailArg);
const die = (m) => { console.error(m); process.exit(1); };

function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error('Rode num terminal interativo (a senha é digitada, não passada no comando).'));
    stdout.write(prompt);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let buf = '';
    const done = (v, e) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); stdout.write('\n'); e ? reject(e) : resolve(v); };
    const on = (s) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') return done(buf);
        if (ch === '\u0003') return done(null, new Error('cancelado'));
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.on('data', on);
  });
}

try {
  if (!process.env.DATABASE_URL) die('DATABASE_URL não definido. Antes: set -a; . ~/rastro.env; set +a');
  if (cmd === 'add') {
    if (!validEmail(email)) die('Uso: npm run users -- add <email>');
    const p1 = await askHidden(`Senha para ${email} (mín. ${MIN_PASSWORD} caracteres): `);
    if (p1.length < MIN_PASSWORD) die(`Senha curta: precisa de pelo menos ${MIN_PASSWORD} caracteres.`);
    const p2 = await askHidden('Repita a senha: ');
    if (p1 !== p2) die('As senhas não conferem. Nada foi gravado.');
    const r = await setUser(email, p1);
    console.log(r.created ? `admin criado: ${email}` : `senha trocada: ${email}`);
  } else if (cmd === 'remove') {
    if (!email) die('Uso: npm run users -- remove <email>');
    console.log((await removeUser(email)) ? `removido: ${email}` : `não existe: ${email}`);
  } else if (cmd === 'list') {
    const rows = await listUsers();
    if (!rows.length) console.log('nenhum admin cadastrado (o painel abre com a senha única HM_PASSWORD)');
    const ST = { pending: 'aguardando aprovação', active: 'ativo', blocked: 'recusado' };
    for (const r of rows) console.log(`${r.email}  ${ST[r.status] || r.status}, ${r.role === 'admin' ? 'admin' : 'membro'}${r.has_password ? ', com senha local' : ''}${r.provider ? ', via ' + r.provider : ''}  (criado ${new Date(r.created_at).toISOString().slice(0, 10)})`);
  } else {
    die('Uso: npm run users -- add <email> | remove <email> | list');
  }
  process.exit(0);
} catch (e) {
  die('erro: ' + (e.message || e));
}
