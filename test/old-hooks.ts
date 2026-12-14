/**
 * The hook an older zita's `zita hooks install` wrote, as it wrote it: the
 * kept hook runs first, then `zita check commit|push` by the command's full
 * path. Tests put it in a checkout to see zita remove it.
 */
export function oldZitaHook(name: "pre-commit" | "pre-push", cli: string): string {
  const stage = name === "pre-commit" ? "commit" : "push";
  return [
    "#!/bin/sh",
    `# zita-hook: ${name}`,
    "# Installed by `zita hooks install`. `zita hooks uninstall` removes it and puts back the hook it kept.",
    `kept="$(dirname "$0")/${name}.before-zita"`,
    'if [ -x "$kept" ]; then "$kept" "$@" || exit $?; fi',
    `node='${process.execPath}'`,
    '[ -x "$node" ] || node=node',
    `cli='${cli}'`,
    'if [ ! -f "$cli" ]; then',
    `  echo "zita: $cli is gone, so this ${stage} is not checked. Reinstall zita, or delete $0." >&2`,
    "  exit 0",
    "fi",
    `"$node" "$cli" check ${stage} '.'`,
    "exit $?",
    "",
  ].join("\n");
}
