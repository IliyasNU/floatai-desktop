// Ставит Chromium для e2e в .playwright/ внутри проекта (путь без не-ASCII символов).
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../.playwright', import.meta.url));
execSync('npx playwright install chromium', {
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: target },
});
