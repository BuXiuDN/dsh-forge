// Directory names skipped by every repository walker (syntax check, lint, secret scan).
// Each entry must be generated or local-only and listed in .gitignore, so skipping it
// never hides committed content from the secret scanner.
export const EXCLUDED_DIRS = Object.freeze(['node_modules', '_asar_full', '.git', '.cache', 'coverage', 'dist', 'graphify-out'])
const excluded = new Set(EXCLUDED_DIRS)
export function isExcludedDir(name) {
  return excluded.has(name)
}
