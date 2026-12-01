// Arquivo de entrada para o Passenger (cPanel → Application Manager / CloudLinux → Setup Node.js App).
// O projeto é ESM ("type": "module"); o Passenger carrega a entrada com require(), por isso este .cjs.
import('./server/index.mjs').catch((e) => { console.error('[rastro] não subiu:', e); process.exit(1); });
