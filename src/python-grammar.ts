/**
 * ast-grep's Python grammar. Python is not built into the engine: the grammar
 * is registered once, when this module is first loaded, for the rules and the
 * code model alike.
 */
import python from "@ast-grep/lang-python";
import { registerDynamicLanguage } from "@ast-grep/napi";

/** The name the engine knows the grammar by. */
export const PYTHON = "python";

/**
 * Why the grammar could not load on this machine (no prebuilt parser for it),
 * or `null`.
 */
export const pythonProblem: string | null = (() => {
  try {
    registerDynamicLanguage({ [PYTHON]: python });
    return null;
  } catch (error) {
    return `the Python grammar cannot load on this machine: ${error instanceof Error ? error.message : String(error)}`;
  }
})();
