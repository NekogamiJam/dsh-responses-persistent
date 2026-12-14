# dsh-responses-persistent

[简体中文](README.md) · [Test notes (Chinese)](TESTING.zh-CN.md) · [Releases](https://github.com/NekogamiJam/dsh-responses-persistent/releases)

Adds **Persistent** to the reasoning menu of selected OpenAI Responses models in DeepSeek Harness. The model sees a UTC deadline and can use local clock tools across steps. This is a client-side implementation inspired by Codex CLI 0.177.4, not OpenAI's hosted Persistent API.

## Install and try

Download [the prebuilt tarball](https://github.com/NekogamiJam/dsh-responses-persistent/releases/latest/download/dsh-responses-persistent.tgz) and add it through the DSH plugin manager. Alternatively, from the download directory:

```sh
dsh plugin add ./dsh-responses-persistent.tgz
```

1. In Settings → Models, edit a saved OpenAI Responses provider. Expand a model, enable reasoning levels, click **Add Persistent** and save. The fixed `24h` field is disabled by design.
2. In an idle standard session, choose that model and select **Persistent** under reasoning effort. To leave Persistent, select a regular effort such as Medium. The selection is scoped to the session, provider, model and endpoint digest.
3. Try: “Call clock__curr_time once, report the UTC time and the visible deadline, then stop. Do not wait or modify files.” If a request keeps returning HTTP 400, stop retries. Never post credentials or raw transcripts in issues.

## Compatibility and cost

Target: DSH 0.3.0-rc.1 desktop, Node.js 22+, standard pi-ai streaming HTTP Responses. No runtime npm dependencies. A short GPT-6.3 Astra test on Muze AI succeeded with the same compatibility path in 0.2.0. **Direct OpenAI access is unverified.** Gateways must accept `reasoning.effort: "disabled"` and `reasoning.context: "all_turns"`. Selecting the menu item does not prove that the server supports a particular reasoning capability.

The host wraps fetch for selected main requests only. It adds developer instructions, requests encrypted reasoning, and provides a 24-hour budget refreshed on the first request after 12 hours. The budget does not keep DSH running or override provider and tool timeouts. `clock__curr_time` reads system UTC; `clock__sleep` waits 1–43,200,000 ms and supports cancellation and early wake-up. Long turns may cost substantially more. No background scheduling, WebSocket support or in-flight recovery after restart. The UI adapter depends on the DSH model directory and editor layout.

[Responses Media](https://github.com/NekogamiJam/dsh-responses-media) adds audio and video support independently. Neither plugin requires the other.

## Development

Run `npm ci --ignore-scripts`, `npm run check` and `npm test`. Tagged releases build a single verified tarball, attach it to GitHub Releases and use the same artifact for npm Trusted Publishing when enabled. [MIT](LICENSE).
