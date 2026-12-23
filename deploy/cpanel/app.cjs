// Startup file for a cPanel Node.js app (Passenger); copy it into the app folder as app.js. Passenger loads it with
// require(), so it is CommonJS and imports the ESM API from the checked-out repo (~/hisabi, or HISABI_DIR).
// See deploy/cpanel/README.md.
const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const repo = process.env.HISABI_DIR || join(homedir(), 'hisabi');
const envFile = join(repo, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile); // values set in the cPanel screen win
process.env.WEB_DIST ||= join(repo, 'apps/web/dist');

import(pathToFileURL(join(repo, 'apps/api/dist/main.js')).href).catch((err) => {
  console.error('Hisabi failed to start:', err);
  process.exit(1);
});
