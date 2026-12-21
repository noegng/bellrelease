import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const PROTO_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const REPO_ROOT = join(PROTO_ROOT, '..');
export const ORIGINAL_PNG = join(REPO_ROOT, 'fixtures/amara-original.png');
export const RETOUCHED_PNG = join(REPO_ROOT, 'fixtures/amara-retouched.png');
export const EXISTING_PUBLIC_JSON = join(REPO_ROOT, 'zk/public.json');
export const BUILD_DIR = join(PROTO_ROOT, 'build');
export const OUT_DIR = join(PROTO_ROOT, 'out');
export const FIXTURES_DIR = join(PROTO_ROOT, 'fixtures');
