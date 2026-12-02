/**
 * Resolve hook so the standalone checkers can import the app's `@/lib/...`
 * modules with plain node (Next handles this itself; node does not). A checker
 * registers it and then imports the library dynamically:
 *
 *   register("./alias-loader.mjs", import.meta.url);
 *   const { applyScreen } = await import("../lib/screener.ts");
 *
 * Type-only imports are stripped before resolution, so only value imports
 * (`@/lib/indicators`, `@/lib/utils`, …) ever reach this hook.
 */

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    const url = new URL(`../${specifier.slice(2)}.ts`, import.meta.url);
    return next(url.href, context);
  }
  return next(specifier, context);
}
