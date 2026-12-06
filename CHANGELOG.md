# Changelog

## 0.3.0-standalone.20261206.1

- Add `ezil setup claude [--json] [--result-file <absolute path>] [--model <id>]`. On an EZiL OS computer it runs the published EZiL Claude Code setup helper (release r3, byte-pinned) with Node, proves one managed reply through the computer's signed-in relay, and reports one stable `ezil.setup.claude.v1` result. `--result-file` writes the same result to a new private file, so an assistant can read it after its terminal moved the command to the background.
- Add `skills/ezil-provider-setup/SKILL.md`, the Code assistant skill that runs it and reads the result file.

## 0.3.0-standalone.20261120.2

- Renew repository-scoped Git access on the current Code branch while preserving local changes and commits.

## 0.3.0-standalone.20261110.1

- Accept opaque native Git passwords containing `?expires=` while preserving size, control, whitespace, and colon guards.
- Exercise native-format credentials through private-FD clone and the real Git credential protocol.

## 0.3.0-standalone.20261110.0

- Add standalone v2 private-FD repository open with exact EZiL ID identity, Cloudflare repository metadata, and declared read/write scope.
- Preserve local work on matching reuse, enforce the authorized branch, and cancel bounded Git operations without exposing credentials.


All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-10-21

### Added
- `ezil auth login` signs in with EZiL ID (https://id.ezil.work, device code) when the API offers it (`GET /cli/config`), then exchanges the identity for the usual EZiL session. Git keeps using short-lived EZiL grants; Auth0 tokens are never stored or printed. `--legacy` keeps the EZiL device code.
- `ezil clone [repository]`: clone your task repository through github.ezil.work.
- `curl -fsSL https://github.ezil.work/start.sh | sh -s -- [repository]`: install, sign in and clone in one line.

## [0.1.0] - 2026-10-02

First public release.

### Added
- `ezil auth login | logout | status | sessions` and `ezil whoami`: device-code sign-in approved in the browser, with
  the session stored in the OS keychain where one exists.
- `ezil git-credential`: a Git credential helper for `github.ezil.work` and `git.ezil.work` that hands git a
  per-repository grant (≤ 15 min) for each operation; `ezil auth login` configures it.
- `ezil connect | hook | flush`: session evidence for EZiL Works.
- The `github.ezil.work` gateway: Git smart HTTP, authorized per operation, push ref updates recorded.
- Installers (`/install.sh`, `/install.ps1`) that verify SHA-256 before installing; standalone binaries for macOS,
  Linux and Windows; the `@ezilhq/cli` npm package (Node 22+).
