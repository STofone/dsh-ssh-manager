# Third-Party Notices

## mcp-ssh-manager (upstream)

This project is an integration for **mcp-ssh-manager** and vendors a copy of its
browser UI source under `upstream/ui/`.

- Project: mcp-ssh-manager
- Repository: https://github.com/bvisible/mcp-ssh-manager
- Version: v4.9.0 (commit 40ceae2feff2257370f62e6533c6ffbf4395b363)
- License: MIT
- Copyright: Copyright (c) 2024 MCP SSH Manager Contributors

The runtime engine is installed unmodified from npm as `mcp-ssh-manager@4.9.0`.
The UI copy under `upstream/ui/` retains the upstream license at
`upstream/LICENSE` and its original README at `upstream/ui/README.md`.

```
MIT License

Copyright (c) 2024 MCP SSH Manager Contributors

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

## Fonts embedded in the built stylesheet

`upstream/ui/src/assets/fonts/` contains four WOFF2 files that the build inlines
into `lib/app.css` as `data:` URIs:

- **Forum** — SIL Open Font License 1.1
- **Karla Variable** — SIL Open Font License 1.1 (from `@fontsource-variable/karla` 5.3.0)
- **JetBrains Mono** (Regular, Bold) — SIL Open Font License 1.1

The font files come from the upstream `mcp-ssh-manager` repository at the
pinned version above; see their original distribution for the full OFL text.

## npm dependencies

The build and runtime dependencies listed in `package.json` (for example
`@modelcontextprotocol/sdk`, `mcp-ssh-manager`, React, Vite, Tailwind CSS,
Radix UI, xterm.js, and others) are distributed under their own licenses.
Their license files are present in the installed packages under
`node_modules/`; `npm pack` includes only the declared `files` in this
package, so transitive dependency sources are not vendored in the tarball.
