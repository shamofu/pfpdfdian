# Contributing to pfpdfdian

Report bugs in [GitHub Issues](https://github.com/shamofu/pfpdfdian/issues). Include your Obsidian Desktop version, pfpdfdian version, operating system, and the steps to reproduce the problem. Describe what you expected and what happened. A small sample note is especially helpful for layout problems.

For PDF build or export problems, include the output of `pfpdf --version` and the relevant lines from **Preview options → Build Log**. Remove private document text and local paths before sharing.

Submit fixes through [GitHub pull requests](https://github.com/shamofu/pfpdfdian/pulls). Link the related issue if there is one and describe how you verified the fix.

## Security checks

CodeQL analyzes JavaScript, TypeScript, and GitHub Actions workflows. OSV-Scanner checks the packages in `pnpm-lock.yaml` and reports newly introduced vulnerabilities on pull requests. Pushes to `main` and weekly scans cover all locked dependencies. You can also run a full scan from the **Security / OSV-Scanner** workflow in the Actions tab. View the results from both scanners in [code scanning alerts](https://github.com/shamofu/pfpdfdian/security/code-scanning).

OSV-Scanner and `pnpm audit` findings are advisory. The CI **Quality** job logs the results of `pnpm audit --prod` and `pnpm audit --dev` separately.
