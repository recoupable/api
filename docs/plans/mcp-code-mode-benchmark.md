# Recoup code mode benchmark

December 2, 2026. Ran 200 scored tasks through Recoup's configured AI Gateway using GPT-5.4 Nano and GPT-5.4 at low reasoning effort. This is a **synthetic Recoup workflow benchmark**. Both interfaces used the same in-memory draft, artifact and catalog operations. The direct route is still a proposal and the current delegated OAuth profile excludes case save and read. The harness uses fresh simulated state as the authorization and persistence fixture. Installed clients, API permission parity and production costs require separate verification. [Installed qualification](https://github.com/recoupable/mono/issues/752)

## Decision

- **Read.** Use a host-native file reader or scoped MCP resource for a simple file read. Both models read 10/10 directly. Nano's median successful read was 1.68 s with direct tools versus 2.81 s with the improved code mode. Keep the top-level profile at `search` and `execute`. A dedicated MCP `read` tool needs an installed-client gap that the existing resource path cannot cover.
- **Edit.** Prefer the authorized staged-text reference for exact replacement, with a version-checked save and independent byte-for-byte readback. Direct edits succeeded 20/20 across both models. Improved code mode with inline parameters succeeded 18/20, with one incorrect saved draft and one no-write. Staged text improved to 19/20. Test the staged and host-native direct editing paths on the installed client. Keep a dedicated `edit` tool behind the existing evidence gate. A required client or model that still reproduces the failure and passes with a direct editor needs a qualified direct editing path before claiming that capability.
- **Catalog.** Keep code mode for composition, with exact operation names, runnable examples and separately qualified models. Nano with examples cost about **$0.00244 per verified success** and passed **9/10**. GPT-5.4 with direct tools cost **$0.01816** and passed **10/10**. The smaller model was cheaper on this workload and had lower observed correctness. GPT-5.4 code mode also passed 10/10. Test larger catalogs, permission changes and ambiguous or incomplete evidence before promoting autonomous writes.

## Results

Tokens and seconds are medians among successful trials. The estimated cost per verified success includes model charges for failed trials in the same group. Tool errors include errors that the model recovered from. Prices use published standard input, cached input and output rates. The 200 trials used about **$1.52 in estimated model charges**. [GPT-5.4 pricing](https://vercel.com/ai-gateway/models/openai/gpt-5.4) · [Nano pricing](https://vercel.com/ai-gateway/models/openai/gpt-5.4-nano)

| Task | Model | Interface | Verified success | Median tokens | Median seconds | Cost per success | Tool errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| File read | GPT-5.4 Nano | Direct tools | 10/10 | 605 | 1.68 | $0.00017 | 0 |
| File read | GPT-5.4 Nano | Initial code mode | 0/10 | — | — | — | 50 |
| File read | GPT-5.4 Nano | Code mode with examples | 10/10 | 2,098 | 2.81 | $0.00055 | 0 |
| File read | GPT-5.4 | Direct tools | 10/10 | 601 | 1.58 | $0.00199 | 0 |
| File read | GPT-5.4 | Initial code mode | 10/10 | 1,262 | 3.56 | $0.00493 | 0 |
| File read | GPT-5.4 | Code mode with examples | 10/10 | 2,149 | 3.38 | $0.00720 | 0 |
| Release brief edit | GPT-5.4 Nano | Direct tools | 10/10 | 1,500 | 5.95 | $0.00074 | 5 |
| Release brief edit | GPT-5.4 Nano | Initial code mode | 0/10 | — | — | — | 48 |
| Release brief edit | GPT-5.4 Nano | Code mode with examples | 9/10 | 13,416 | 12.25 | $0.00313 | 12 |
| Release brief edit | GPT-5.4 Nano | Code mode with staged text | 9/10 | 8,628 | 9.53 | $0.00246 | 4 |
| Release brief edit | GPT-5.4 | Direct tools | 10/10 | 1,374 | 3.65 | $0.00543 | 0 |
| Release brief edit | GPT-5.4 | Initial code mode | 10/10 | 2,957 | 5.50 | $0.01201 | 0 |
| Release brief edit | GPT-5.4 | Code mode with examples | 9/10 | 3,855 | 6.63 | $0.01756 | 1 |
| Release brief edit | GPT-5.4 | Code mode with staged text | 10/10 | 3,985 | 7.28 | $0.01720 | 0 |
| Catalog check | GPT-5.4 Nano | Direct tools | 9/10 | 5,662 | 7.24 | $0.00172 | 1 |
| Catalog check | GPT-5.4 Nano | Initial code mode | 1/10 | 18,781 | 15.77 | $0.03236 | 51 |
| Catalog check | GPT-5.4 Nano | Code mode with examples | 9/10 | 8,190 | 10.31 | $0.00244 | 0 |
| Catalog check | GPT-5.4 | Direct tools | 10/10 | 5,604 | 7.95 | $0.01816 | 0 |
| Catalog check | GPT-5.4 | Initial code mode | 10/10 | 5,236 | 10.64 | $0.02461 | 0 |
| Catalog check | GPT-5.4 | Code mode with examples | 10/10 | 6,391 | 9.82 | $0.02583 | 0 |

The baseline gave the direct interface four named operations and the code interface two tools, with operation schemas returned by search. Model traces from a separate diagnostic run show Nano using a file ID in place of an operation name, omitting the required per-effect key, and sending invalid JavaScript. The second run clarified operation names and added example programs to discovery. The staged edit run gave both models an authorized reference to the exact text. Each reported group used ten identical task variants across modes. The variants changed artifact IDs, review codes and which tracks were missing identifiers. The exact replacement text was held constant.

## Scoring and reproduction

- **File read.** The saved synthetic file must actually be read. The reply must match its exact review code. No edits or cases can be created.
- **Release brief edit.** The saved document must match the expected UTF-8 bytes, including quotes, backticks, backslashes and links. The duplicate excerpt in Rollout stays in place. Require one draft revision and zero publications.
- **Catalog check.** The saved cases must match the exact four tracks whose recording IDs are missing in a 32-track, four-page catalog. The reply must include those track IDs. This fixture covers missing versus present IDs. Installed qualification also tests existing cases, failed lookups and stale evidence.

Run the [synthetic benchmark runner](mcp-code-mode-benchmark.mjs) with Node and an authorized `AI_GATEWAY_API_KEY`. Run it in a disposable environment with the embedded synthetic fixtures and an evaluation-only gateway key. Its local JavaScript context is a fixture runner. Production isolation is specified separately. Use independent output files per treatment.

```sh
node docs/plans/mcp-code-mode-benchmark.mjs selftest
node docs/plans/mcp-code-mode-benchmark.mjs baseline 0 10 /tmp/recoup-baseline.jsonl
node docs/plans/mcp-code-mode-benchmark.mjs guided 0 10 /tmp/recoup-guided.jsonl
node docs/plans/mcp-code-mode-benchmark.mjs staged 0 10 /tmp/recoup-staged.jsonl
```

The comparison uses a small direct catalog and skips installed startup, OAuth, tool deferral, provider persistence and actual file-transfer latencies. The later runs used a different worker count. Treat later-run latency as descriptive. Ten trials per cell provide a direction for design and leave the installed qualification and the spec's model-utility gate open.
