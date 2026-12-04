#!/usr/bin/env bash
# Cuts down the fonts zita's pages embed, and writes them to fonts/.
#
# The pages carry their fonts inside the file, so each face is cut down to the
# characters the pages use. Run it by hand when a page needs a character the
# cut-down faces lack; the build reads the files in fonts/ and fetches nothing.
#
# Needs fonttools with brotli (`pip install fonttools brotli`) and the two
# families' release files, both under the SIL Open Font License 1.1:
#   JetBrains Mono 2.304: https://github.com/JetBrains/JetBrainsMono/releases/tag/v2.304
#   IBM Plex Mono 1.1.0:  https://github.com/IBM/plex/releases/tag/%40ibm%2Fplex-mono%401.1.0
#
# Usage: scripts/subset-fonts.sh <JetBrainsMono-2.304 folder> <ibm-plex-mono folder>
set -euo pipefail

jetbrains="${1:?the unzipped JetBrains Mono release}"
plex="${2:?the unzipped IBM Plex Mono release}"
out="$(cd "$(dirname "$0")/.." && pwd)/fonts"
mkdir -p "$out"

# Latin text, punctuation, arrows, the return key, box drawing, block elements and geometric shapes.
TEXT="U+0020-007E,U+00A0-00FF,U+0100-017F,U+2010-2027,U+2030-203A,U+2190-2193,U+2212,U+23CE,U+2500-257F,U+2580-259F,U+25A0-25FF,U+2715,U+FFFD"
# The digits only: IBM Plex Mono's figures.
DIGITS="U+0030-0039"

cut() {
  pyftsubset "$1" --unicodes="$2" --flavor=woff2 --layout-features='' --no-hinting --desubroutinize --output-file="$out/$3"
}
cut "$jetbrains/fonts/ttf/JetBrainsMono-Regular.ttf" "$TEXT" jetbrains-mono-regular.woff2
cut "$jetbrains/fonts/ttf/JetBrainsMono-Bold.ttf" "$TEXT" jetbrains-mono-bold.woff2
cut "$plex/fonts/complete/ttf/IBMPlexMono-Regular.ttf" "$DIGITS" plex-mono-digits-regular.woff2
cut "$plex/fonts/complete/ttf/IBMPlexMono-Bold.ttf" "$DIGITS" plex-mono-digits-bold.woff2
# IBM Plex reserves its name: a cut-down copy is a modified version, so it is renamed (SIL OFL 1.1, condition 3).
for weight in regular bold; do
  python3 - "$out/plex-mono-digits-$weight.woff2" "$weight" <<'PY'
import sys
from fontTools.ttLib import TTFont
file, weight = sys.argv[1], sys.argv[2]
font = TTFont(file)
family, style = "zita digits", ("Bold" if weight == "bold" else "Regular")
names = {1: family, 2: style, 3: f"{family} {style}", 4: f"{family} {style}", 6: f"zitadigits-{style}", 16: family, 17: style}
for record in list(font["name"].names):
    if record.nameID in names:
        record.string = names[record.nameID]
font.save(file)
PY
done
cp "$jetbrains/OFL.txt" "$out/OFL-JetBrainsMono.txt"
cp "$plex/LICENSE.txt" "$out/OFL-IBMPlexMono.txt"
ls -l "$out"
