# DimOS Desktop apps as program files

Every installed Desktop app's `dimos.yaml` (spec v1.5 to v1.11), converted by `scripts/dimos_yaml_to_program.js`
and then refined by hand (comments put back, zenoh rules given their message encodings, non-JSON bodies given
`x-encoding`). Each `program.yaml` here passes `main.js check`.

Where each dimos.yaml key went:

| dimos.yaml | program.yaml |
|---|---|
| `title`, `theme`, `dev`, `connects`, `frontend.css`, `uses."@css"` | `desktop-app@1.0.0` |
| `uses."@desktop-gateway".env` | `desktop-app@1.0.0` `env` |
| `provides.x-private` | `desktop-app@1.0.0` `private` |
| a flake whose `dimosApp` has `bin/dimos-app-server` / a static `frontend/` | `desktop-app@1.0.0` `serves: {server: ...}` / `serves: static` |
| `uses.<provider>` endpoints (and `version`, `optional`) | `http-client@1.0.0` `providers`, keyed by provider |
| `provides` (OpenAPI 3.1) | `http-api@1.0.0` (the same document) |
| `zenoh`, `uses."@zenoh-gateway"` | `zenoh-acl@1.0.0` (`gateway` = the version range) |
| `caches`, `nix.cache`, the flake's `packages.<system>.dimosApp` | `nix-package@1.0.0` |
| `version` | the program's `version` |
| `spec-version` | gone: each standard's exact version in `follows` says what the file was checked against |

To convert another app: `deno run -A scripts/dimos_yaml_to_program.js <app checkout> examples/apps/<name>`,
then `deno run -A main/main.js rehash examples/apps/<name>` and `deno run -A main/main.js check ...`.
