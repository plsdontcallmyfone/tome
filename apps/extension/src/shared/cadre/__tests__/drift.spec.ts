// The committed snapshot of the Cadre repo's vectors and IDLs must equal the live files
// when a Cadre repo checkout is present. Refresh: copy the live files over fixtures/.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CADRE_SOL_DIR, FIXTURES, SHARED_FILES } from './repo-paths';

describe('Cadre repo snapshot', () => {
  for (const [name, f] of Object.entries(SHARED_FILES)) {
    const live = resolve(CADRE_SOL_DIR, f.live);
    it.runIf(existsSync(live))(`${name} matches ${f.live}`, () => {
      const a = JSON.parse(readFileSync(live, 'utf8'));
      const b = JSON.parse(readFileSync(resolve(FIXTURES, f.snapshot), 'utf8'));
      expect(b).toEqual(a);
    });
  }
});
