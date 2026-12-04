// Loads ./.env before any other module reads process.env (ES imports run in order).
// Real environment variables win over the file.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
// NO_DOTENV=1 (set by the tests) keeps a developer's real keys out of test runs.
if (!process.env.NO_DOTENV && existsSync(file)) process.loadEnvFile(file);
