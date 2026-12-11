// Cross-platform `rm -rf dist` (run from the package folder): a stale build must never end up in
// the tarball.
import { rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
