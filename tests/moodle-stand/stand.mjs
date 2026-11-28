// Starts, fills, and resets the local Moodle used by tests/e2e/moodle-stand.spec.ts.
//   node tests/moodle-stand/stand.mjs up --moodle <Moodle 4.5 source folder>
//   node tests/moodle-stand/stand.mjs reset
//   node tests/moodle-stand/stand.mjs info    (creates the course and quiz if needed, prints their IDs as JSON)
//   node tests/moodle-stand/stand.mjs down
// A separate stand, with its own Docker project, volumes and port, leaves the usual one alone:
//   FLOATAI_STAND_PROJECT=floatai-moodle-stand-2 FLOATAI_STAND_PORT=8766 node tests/moodle-stand/stand.mjs up --moodle <dir>
// The browser test then needs FLOATAI_STAND_URL=http://localhost:8766 (see tests/e2e/moodle-stand.spec.ts).
// The Moodle source is not part of this repository. Get it with:
//   git clone --depth 1 --branch MOODLE_405_STABLE https://github.com/moodle/moodle.git
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const stand = JSON.parse(fs.readFileSync(path.join(here, 'stand.json'), 'utf8'));
const project = process.env.FLOATAI_STAND_PROJECT || 'floatai-moodle-stand';
const port = process.env.FLOATAI_STAND_PORT || '8765';
if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project) || !/^\d{2,5}$/.test(port)) throw new Error('Invalid FLOATAI_STAND_PROJECT or FLOATAI_STAND_PORT');
const compose = ['compose', '-f', path.join(here, 'compose.yaml'), '-p', project];
process.env.FLOATAI_STAND_PORT = port;

/** config.php with the address of this stand. */
function configFile() {
  const text = fs.readFileSync(path.join(here, 'config.php'), 'utf8').replace('http://localhost:8765', `http://localhost:${port}`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-stand-')), 'config.php');
  fs.writeFileSync(file, text);
  return file;
}

function docker(args, options = {}) {
  return execFileSync('docker', [...compose, ...args], { stdio: options.capture ? 'pipe' : 'inherit', encoding: 'utf8' });
}

const php = (args, options) => docker(['exec', '-T', '-u', 'www-data', 'web', 'php', ...args], options);

/** Copies the current setup and reset scripts into the stand, so a changed script takes effect without reinstalling. */
function copyScripts() {
  for (const [file, target] of [['setup.php', 'floatai_stand_setup.php'], ['reset.php', 'floatai_stand_reset.php']]) {
    docker(['cp', path.join(here, file), `web:/var/www/html/${target}`], { capture: true });
  }
  docker(['exec', '-T', 'web', 'chown', 'www-data:www-data', '/var/www/html/floatai_stand_setup.php', '/var/www/html/floatai_stand_reset.php'], { capture: true });
}

function installed() {
  try {
    docker(['exec', '-T', 'web', 'test', '-f', '/var/www/moodledata/floatai-installed'], { capture: true });
    return true;
  } catch {
    return false;
  }
}

async function waitForDatabase() {
  for (let i = 0; i < 60; i++) {
    try {
      docker(['exec', '-T', 'db', 'pg_isready', '-U', 'moodle'], { capture: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error('The stand database did not start');
}

async function up() {
  const flag = process.argv.indexOf('--moodle');
  const moodle = flag > 0 ? process.argv[flag + 1] : process.env.MOODLE_DIR;
  docker(['up', '-d']);
  await waitForDatabase();
  if (!installed()) {
    if (!moodle || !fs.existsSync(path.join(moodle, 'version.php'))) {
      throw new Error('Pass the Moodle 4.5 source folder with --moodle <dir> or MOODLE_DIR');
    }
    console.log('Copying Moodle into the stand volume…');
    docker(['cp', `${path.resolve(moodle)}/.`, 'web:/var/www/html']);
    docker(['exec', '-T', 'web', 'rm', '-rf', '/var/www/html/.git']);
    docker(['exec', '-T', 'web', 'chown', '-R', 'www-data:www-data', '/var/www/html', '/var/www/moodledata']);
    docker(['cp', configFile(), 'web:/var/www/html/config.php']);
    for (const [file, target] of [['setup.php', 'floatai_stand_setup.php'], ['reset.php', 'floatai_stand_reset.php']]) {
      docker(['cp', path.join(here, file), `web:/var/www/html/${target}`]);
    }
    console.log('Installing Moodle. This takes a few minutes…');
    php(['admin/cli/install_database.php', '--agree-license', '--fullname=FloatAI stand', '--shortname=stand',
      '--summary=Local test site', '--adminuser=admin', `--adminpass=${stand.adminPassword}`, '--adminemail=admin@example.invalid']);
    docker(['exec', '-T', 'web', 'touch', '/var/www/moodledata/floatai-installed']);
  } else {
    copyScripts();
  }
  const out = php(['floatai_stand_setup.php', stand.password], { capture: true });
  console.log(out.trim());
}

const command = process.argv[2];
if (command === 'up') await up();
else if (command === 'reset') {
  copyScripts();
  php(['floatai_stand_reset.php']);
} else if (command === 'down') docker(['down']);
else if (command === 'info') {
  copyScripts();
  console.log(php(['floatai_stand_setup.php', stand.password], { capture: true }).trim());
}
else {
  console.error('Usage: node tests/moodle-stand/stand.mjs up|reset|down|info');
  process.exit(1);
}
