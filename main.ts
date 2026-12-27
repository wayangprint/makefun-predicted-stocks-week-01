// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
// Sandbox entrypoint (program/v1, Node 22, stdlib only): copies PREDICTED.json
// from the repository root to /output/PREDICTED.json. Live trading runs outside
// the sandbox via node/bot.mjs. No secrets are read here.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const ENTRY_NAME = 'wayang-equities-desk';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), join(OUTPUT_DIR, 'PREDICTED.json'));
  console.log(`${ENTRY_NAME}: PREDICTED.json copied to ${OUTPUT_DIR}`);
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
