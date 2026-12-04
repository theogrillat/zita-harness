# Third-party code and fonts in zita

## pi-pair-programmer

The per-edit reviewers in `src/reviews/` and their tests in `test/reviews/` are copied from pi-pair-programmer and then changed for zita.

- Upstream: https://github.com/T-moz/pi-pair-programmer, by Matthieu Pernelle.
- Copied from: https://github.com/theogrillat/pi-pair-programmer, branch `feat/live-review-feed-stats`, commit `5e5511d` (a fork of the upstream above, with the review feed, sidebar and stats views).
- Licence: MIT, reproduced below and in `src/reviews/LICENSE`.

```text
MIT License

Copyright (c) 2026 Matthieu Pernelle

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fonts of the report's page

The page `zita report` writes carries two fonts inside it, each cut down to the characters the page uses by `scripts/subset-fonts.sh`. The cut-down files are in `fonts/`, next to their licences.

- **JetBrains Mono** 2.304, regular and bold, by The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono). Licence: SIL Open Font License 1.1, in `fonts/OFL-JetBrainsMono.txt`.
- **IBM Plex Mono** 1.1.0, regular and bold, the digits 0 to 9 only, by IBM Corp. (https://github.com/IBM/plex). Licence: SIL Open Font License 1.1, in `fonts/OFL-IBMPlexMono.txt`. "Plex" is a Reserved Font Name: the cut-down copy is a modified version, so it is renamed "zita digits". IBM Plex® is a trademark of IBM Corp.
