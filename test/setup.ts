import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll } from 'vitest';

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-vitest-home-'));
process.env.QINGMEI_HOME = isolatedHome;

afterAll(() => {
  fs.rmSync(isolatedHome, { recursive: true, force: true });
});
