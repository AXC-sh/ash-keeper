// Creates and migrates the test database once, before any test file runs. Without this, test files
// that import src/db/index.ts start in parallel and race to create the same tables on a fresh
// database ("CREATE TABLE `banks`" fails in one of them); a CI checkout always starts fresh.
export async function setup() {
  await import('./src/db/index.js');
}
