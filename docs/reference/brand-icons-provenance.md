---
id: REF-brand-icons-provenance
kind: reference
title: Brand icon provenance
status: accepted
created: 2026-12-06
updated: 2026-12-06
---
# Brand icon provenance

Spec [0049](../specs/0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) draws a brand mark beside each model provider, subscription harness, identity provider and system connector, in place of spec 0036's two-letter monograms. The marks are vendored as path data in `services/web/src/lib/brand-icons.ts` and drawn by `services/web/src/components/BrandIcon.tsx`. No icon package is added (STD-0001).

## Where the marks come from

- **Simple Icons 16.37.0** (released 2026-11-08, CC0-1.0, [simpleicons.org](https://simpleicons.org)). This is the first choice. Each `path` is copied unchanged from the release's `icons/<slug>.svg`.
- **Lobe Icons, `@lobehub/icons-static-svg` 1.104.0** (released 2026-11-18, MIT). Used for the AI marks Simple Icons lacks: OpenAI, Codex, Groq, Cerebras and Together.
  - Each file's `path` elements are joined into one `d`, unchanged.
  - They are drawn with `fill-rule="evenodd"`, as the file is.
  - The MIT notice is reproduced below.
- **Drawn for this repository.** Plain stroked geometry for these marks:
  - Marks with no free file: OmniRoute, acpx, hub-mcp, Paperclip and Antigravity (spec 0061).
  - Marks whose free file carries terms other than CC0 or MIT: Keycloak (Simple Icons lists it under the Linux Foundation's trademark terms), OpenBao (CC-BY-SA-4.0) and Microsoft Entra ID (no free file).
  - Each is an evocation of the product, not its logo.

Both releases were at least 14 days old when fetched on 2026-12-06. Simple Icons' `path` data has no copyright to grant (CC0). A mark's **trademark** stays with its owner: the hub shows a mark only to name the integration it stands for (nominative use), never as its own branding. The repository is public, and this use fits that.

A mark that has a colour takes it from a theme token `--brand-<slug>` in `services/web/src/styles/tokens.css`:

- Each token starts from the vendor's colour.
- It is moved toward white in the dark theme and toward black in the light theme, until it reaches 3.2:1 against both the surface and the raised fill.
- `tests/spec0049.test.ts` checks the 3:1 floor for every token.

A black or white mark has no token and is drawn in the text colour. An unknown slug draws a plain box marked `data-fallback`, never letters.

## Marks

| Slug | Name | Source | Licence | Upstream file | Colour | Used for |
|---|---|---|---|---|---|---|
| `anthropic` | Anthropic | Simple Icons 16.37.0 | CC0-1.0 | [`icons/anthropic.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/anthropic.svg) | text colour | Anthropic API provider |
| `claude` | Claude | Simple Icons 16.37.0 | CC0-1.0 | [`icons/claude.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/claude.svg) | `--brand-claude` | Claude Max harness (`claude-acpx`) |
| `openai` | OpenAI | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/openai.svg` ([repository](https://github.com/lobehub/lobe-icons)) | text colour | OpenAI API provider |
| `chatgpt` | ChatGPT | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/openai.svg` ([repository](https://github.com/lobehub/lobe-icons)) | `--brand-chatgpt` | ChatGPT (OpenAI's mark in ChatGPT's colour) |
| `codex` | Codex | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/codex.svg` ([repository](https://github.com/lobehub/lobe-icons)) | text colour | Codex Plus harness (`codex-acpx`) |
| `google` | Google | Simple Icons 16.37.0 | CC0-1.0 | [`icons/google.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/google.svg) | `--brand-google` | Google |
| `gemini` | Google Gemini | Simple Icons 16.37.0 | CC0-1.0 | [`icons/googlegemini.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/googlegemini.svg) | `--brand-gemini` | Gemini harness (`gemini-acpx`), the Gemini API host |
| `groq` | Groq | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/groq.svg` ([repository](https://github.com/lobehub/lobe-icons)) | `--brand-groq` | Groq preset |
| `cerebras` | Cerebras | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/cerebras.svg` ([repository](https://github.com/lobehub/lobe-icons)) | `--brand-cerebras` | Cerebras preset |
| `together` | Together AI | Lobe Icons static SVG 1.104.0 | MIT | `@lobehub/icons-static-svg` `icons/together.svg` ([repository](https://github.com/lobehub/lobe-icons)) | `--brand-together` | Together preset |
| `openrouter` | OpenRouter | Simple Icons 16.37.0 | CC0-1.0 | [`icons/openrouter.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/openrouter.svg) | `--brand-openrouter` | OpenRouter slot |
| `ollama` | Ollama | Simple Icons 16.37.0 | CC0-1.0 | [`icons/ollama.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/ollama.svg) | text colour | Ollama kind, the local Ollama preset |
| `vllm` | vLLM | Simple Icons 16.37.0 | CC0-1.0 | [`icons/vllm.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/vllm.svg) | `--brand-vllm` | Local vLLM preset |
| `mistral` | Mistral AI | Simple Icons 16.37.0 | CC0-1.0 | [`icons/mistralai.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/mistralai.svg) | `--brand-mistral` | Mistral API host |
| `huggingface` | Hugging Face | Simple Icons 16.37.0 | CC0-1.0 | [`icons/huggingface.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/huggingface.svg) | `--brand-huggingface` | Hugging Face host |
| `github` | GitHub | Simple Icons 16.37.0 | CC0-1.0 | [`icons/github.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/github.svg) | text colour | `git_forge` connector, GitHub OAuth, the bundled skills source |
| `obsidian` | Obsidian | Simple Icons 16.37.0 | CC0-1.0 | [`icons/obsidian.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/obsidian.svg) | `--brand-obsidian` | `obsidian` connector |
| `authentik` | authentik | Simple Icons 16.37.0 | CC0-1.0 | [`icons/authentik.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/authentik.svg) | `--brand-authentik` | authentik identity provider |
| `oidc` | OpenID Connect | Simple Icons 16.37.0 | CC0-1.0 | [`icons/openid.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/openid.svg) | `--brand-oidc` | Generic OpenID Connect identity provider |
| `kubernetes` | Kubernetes | Simple Icons 16.37.0 | CC0-1.0 | [`icons/kubernetes.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/kubernetes.svg) | `--brand-kubernetes` | `kubernetes` connector |
| `proxmox` | Proxmox VE | Simple Icons 16.37.0 | CC0-1.0 | [`icons/proxmox.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/proxmox.svg) | `--brand-proxmox` | `proxmox` connector |
| `opnsense` | OPNsense | Simple Icons 16.37.0 | CC0-1.0 | [`icons/opnsense.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/opnsense.svg) | `--brand-opnsense` | `opnsense` connector |
| `grafana` | Grafana | Simple Icons 16.37.0 | CC0-1.0 | [`icons/grafana.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/grafana.svg) | `--brand-grafana` | `grafana` connector |
| `cloudflare` | Cloudflare | Simple Icons 16.37.0 | CC0-1.0 | [`icons/cloudflare.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/cloudflare.svg) | text colour | `cloudflare` connector (spec 0078) |
| `tailscale` | Tailscale | Simple Icons 16.37.0 | CC0-1.0 | [`icons/tailscale.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/tailscale.svg) | text colour | `tailscale` connector |
| `docker` | Docker | Simple Icons 16.37.0 | CC0-1.0 | [`icons/docker.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/docker.svg) | `--brand-docker` | Docker (box runtimes) |
| `postgres` | PostgreSQL | Simple Icons 16.37.0 | CC0-1.0 | [`icons/postgresql.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/postgresql.svg) | `--brand-postgres` | PostgreSQL |
| `argocd` | Argo CD | Simple Icons 16.37.0 | CC0-1.0 | [`icons/argo.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/argo.svg) | `--brand-argocd` | Argo CD |
| `opentofu` | OpenTofu | Simple Icons 16.37.0 | CC0-1.0 | [`icons/opentofu.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/opentofu.svg) | `--brand-opentofu` | `azure_tofu` connector |
| `mcp` | Model Context Protocol | Simple Icons 16.37.0 | CC0-1.0 | [`icons/modelcontextprotocol.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/modelcontextprotocol.svg) | text colour | `mcp_server` connector |
| `discord` | Discord | Simple Icons 16.37.0 | CC0-1.0 | [`icons/discord.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/discord.svg) | text colour | Discord (chat front end, not built; drawings) |
| `caddy` | Caddy | Simple Icons 16.37.0 | CC0-1.0 | [`icons/caddy.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/caddy.svg) | text colour | Caddy (the VPS proxy; drawings) |
| `traefik` | Traefik Proxy | Simple Icons 16.37.0 | CC0-1.0 | [`icons/traefikproxy.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/traefikproxy.svg) | text colour | Traefik (the proxy compared with Caddy; drawings) |
| `ansible` | Ansible | Simple Icons 16.37.0 | CC0-1.0 | [`icons/ansible.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/ansible.svg) | text colour | Ansible (the platform builds; drawings) |
| `podman` | Podman | Simple Icons 16.37.0 | CC0-1.0 | [`icons/podman.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/podman.svg) | text colour | Podman (the VPS runtime today; drawings) |
| `cilium` | Cilium | Simple Icons 16.37.0 | CC0-1.0 | [`icons/cilium.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/cilium.svg) | text colour | Cilium (c1's network and Gateway; drawings) |
| `homeassistant` | Home Assistant | Simple Icons 16.37.0 | CC0-1.0 | [`icons/homeassistant.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/homeassistant.svg) | text colour | Home Assistant (a c1 app; drawings) |
| `omniroute` | OmniRoute | Drawn for this repository | This repository's own | — (plain geometry, stroked) | `--brand-omniroute` | OmniRoute slot and preset |
| `acpx` | acpx subscription harness | Drawn for this repository | This repository's own | — (plain geometry, stroked) | text colour | Any other acpx harness |
| `hub-mcp` | hub-mcp | Drawn for this repository | This repository's own | — (plain geometry, stroked) | text colour | hub-mcp (37 tools) |
| `entra` | Microsoft Entra ID | Drawn for this repository | This repository's own | — (plain geometry, stroked) | `--brand-entra` | Microsoft Entra ID identity provider |
| `keycloak` | Keycloak | Drawn for this repository | This repository's own | — (plain geometry, stroked) | `--brand-keycloak` | `keycloak` connector, the Keycloak sign-in provider |
| `openbao` | OpenBao | Drawn for this repository | This repository's own | — (plain geometry, stroked) | `--brand-openbao` | `openbao` connector |
| `paperclip` | Paperclip | Drawn for this repository | This repository's own | — (plain geometry, stroked) | `--brand-paperclip` | `paperclip` connector |

| `antigravity` | Antigravity | Drawn for this repository | This repository's own | — (plain geometry, stroked: an arch with an upward arrow) | text colour | Antigravity (agent IDE, an MCP client of hub-mcp; drawings) |
| `web-feed` | Web Feeds | Drawn for this repository | This repository's own | — (plain geometry, stroked: broadcast dot and two arcs) | text colour | `web_feed` connector (RSS 2.0 / Atom 1.0 / JSON Feed) |
| `llamacpp` | llama.cpp | Drawn for this repository | This repository's own | — (plain geometry, stroked: minimal geometric llama silhouette) | text colour | `local-llamacpp` Open-Weight preset |
| `nextjs` | Next.js | Simple Icons 16.37.0 | CC0-1.0 | [`icons/nextdotjs.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/nextdotjs.svg) | text colour | The web app's framework (drawings, spec 0065) |
| `python` | Python | Simple Icons 16.37.0 | CC0-1.0 | [`icons/python.svg`](https://github.com/simple-icons/simple-icons/blob/16.37.0/icons/python.svg) | text colour | loop-engine and hub-mcp (drawings, spec 0065) |

`chatgpt` shares OpenAI's drawing in ChatGPT's colour. Every other slug has its own drawing (`tests/spec0049.test.ts`). The resolvers, all in `brand-icons.ts`, never parse a display name:

- `providerSlug` resolves by kind, `acpx://` harness, base URL host, then provider id.
- `connectorSlug` resolves by connector kind.
- `agentSlug` resolves by the agent's primary model's provider.

## Marks in the drawings (specs 0061 and 0065)

Spec 0061 added seven Simple Icons 16.37.0 marks (`discord`, `caddy`, `traefik`, `ansible`, `podman`, `cilium`, `homeassistant`; each CC0-1.0, none with extra licence terms in Simple Icons' data file, copied unchanged from the release's `icons/<upstream>.svg`) and one in-house glyph (`antigravity`). They take no colour token (text colour), so `tokens.css` is unchanged.

Since spec [0065](../specs/0065-enable-brand-logos-in-reference-drawings.md) (the owner's `GO-LOGOS`, 2026-12-07) the committed drawings in [`images/`](images/README.md) carry marks: a block or tray that names a product shows its mark, 16 px, beside its title, and the block keeps its role symbol. The marks come from [`images/brand_marks.json`](images/brand_marks.json), which `build.py --write-marks` exports from `services/web/src/lib/brand-icons.ts` (the same data as that file's `brandMarksJson()`), and `build.py --check` fails when the two differ. The drawings take only CC0-1.0 (Simple Icons) and MIT (Lobe Icons) marks: the checker refuses any other, so the in-house evocations (Keycloak, OmniRoute and the rest) stay out of them. A mark is used only to name the product it stands for. Spec 0065 added two Simple Icons 16.37.0 marks for them: `nextjs` and `python`.

## Adding a mark

1. Take the `path` from Simple Icons at a release at least 14 days old. If it is missing there, take it from Lobe Icons' static SVGs.
2. If the file's terms are not CC0 or MIT, draw a plain stroked evocation instead.
3. Add the entry to `BRAND_MARKS`, with its `source` and `upstream` file name.
4. If it has a colour, add `--brand-<slug>` to all three blocks of `tokens.css`.
5. Add a row here.
6. Run `npx vitest run tests/spec0049.test.ts tests/spec0061.test.ts` in `services/web`, then `python3 -I docs/reference/images/build.py --write-marks` from the repository root and commit `brand_marks.json`.

## Lobe Icons licence

```
MIT License

Copyright (c) 2023 LobeHub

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
