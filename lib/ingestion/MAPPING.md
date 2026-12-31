# Review a mapping before import

The implementation in this branch adds a pending `mapping` action to the existing private `POST /api/ingestion` endpoint and standard `ingestion` MCP tool. MCP clients can check `tools/list` for `mapping`. HTTP clients should verify support in the deployed schema or release notes. Delegated OAuth cannot call this tool. The [rainfall](../../packages/ingestion/examples/review.mjs) and [royalty](../../packages/ingestion/examples/royalty.mjs) examples exercise the same code without a service, account or model.

## Work through a source

Send `{"action":"mapping","request":{...}}` with the operation below inside `request`. For an organization, also include the same top-level `organization_id` in **every** call. Authentication supplies the acting account. Neither the account nor a claimed policy can be set in the request. Use these operations only with authorized data. Treat cell content as untrusted data.

| Operation | Input | What to check |
| --- | --- | --- |
| `inspect` | `source` as inline bytes, a configured connector, or `{"kind":"job","job_id":"…"}`. Optional `layout` selects a header, delimiter, JSON path or reviewed PDF text layout. | Save `source_id` and `source_sha256`. Check headings, sample values and coordinates. An existing job includes the earlier contract, status, controls and bounded issues. |
| `propose` | `source_id` and `target` | Read `matches`, `tables`, `questions` and `contract`. An unresolved source-backed field leaves the contract null. Keep `proposal_id`. |
| `dry_run` | `proposal_id` | Save `run_id`. Check row dispositions, totals and all controls. Only `eligible` can be accepted. A proposal that cannot compile is held with zero rows evaluated. |
| `revise` | Prior `run_id`, a complete `target` with a new version and a `reason` | Copy the returned target, address open questions, and dry-run the new proposal. Its `previous` summary shows how the change affects held rows and totals. |
| `accept` | Eligible dry-run `run_id` and a nonempty `reason` | A person or an agent with permission for this decision explicitly records acceptance. Retain `acceptance_id`, scope, actor, version and contract digest. |
| `replay` | `acceptance_id` and optionally a new inspected `source_id` | The previously accepted contract runs unchanged. A compatible replay returns `ready`, `run_id`, the contract and a projected gold digest. On a hold, review `drift` and unresolved `questions`. Check `issues`, `controls` and `dispositions` for failed values or totals even when headings are unchanged. Revise from that run ID to use the changed input. |

A source snapshot pins the bytes. A connector runs only when inspecting a new snapshot. An existing job is reopened from its authorized original, even if the connector changed. Inspecting, proposing, revising, dry-running, accepting and replaying create private evidence only. They never dispatch a worker, publish catalog rows or deliver to a destination.

The standard host uses the existing account and organization permission checks. A host with additional reviewer or evidence rules can supply `authorizeMappingAcceptance` on its dependencies or `authorizeAcceptance` in the [portable context](../../packages/ingestion/README.md). This check runs on an eligible decision before it is recorded. It can deny an approval but cannot override a hold or grant access to a scope. Clients cannot set it in the request.

## Describe the desired result

The target uses the [existing contract](./ingestionContractSchema.ts) with source-backed fields or explicit constants. Include the same layout selectors used for inspection. Use `sheet` for an XLSX file containing a single named worksheet. For a multi-sheet file supply `workbook.sheets`, with data, control and reasoned ignore roles. An undeclared tab blocks approval. Sheet-specific `columns` bind physical headings to common names. State exclusions with both source and reason. For a literal, supply `constant` and an independent `evidence_ref`. Never combine a constant with a source or aliases.

```json
{
  "action": "mapping",
  "request": {
    "operation": "propose",
    "source_id": "<source_id>",
    "target": {
      "version": "inventory-1",
      "fields": [
        { "name": "sku", "type": "string", "source": "SKU", "evidence_ref": "Item register" },
        { "name": "quantity", "type": "integer", "aliases": ["Qty"], "unit": "items" }
      ],
      "business_keys": ["sku"],
      "exclusions": [{ "source": "Memo", "reason": "Free text outside the count" }],
      "controls": [{ "field": "quantity", "expected": "5" }]
    }
  }
}
```

For a source-backed field, `source` means an exact heading. If it is omitted, the name and caller-supplied aliases are matched ignoring case, spaces, underscores and hyphens. The engine never invents units, controls, exclusions, key meanings or identifier assignments. Each match points to its source headings and applicable sheet and header row. For an ambiguous match, choose the exact source only after verifying the alternatives.

Keys, control fields and filters, grouped fields, sums, units, allowed-value lists and fields marked `critical: true` require both an explicit source or constant and an independent `evidence_ref` before acceptance. In the example, the guessed quantity can be tested, but still needs confirmation. Verify the reference outside the engine. A caller can misstate evidence. A matching grand total alone cannot establish an account assignment. Use an independently supplied list such as `allowed_values: ["001"]` or a filtered control to constrain assignments. The ordinary pipeline checks every non-null normalized value against the exact strings in the list. Violations retain their original row coordinates and normalized values for reconciliation, hold the job and prevent gold.

## Import only the approved replay

Use a fresh idempotency key and pass the ready replay's exact contract and `source: {kind: "reviewed", run_id: replay.run_id}` to the ordinary `create` operation. A dry run, an incompatible replay or a changed contract cannot select a reviewed source. The worker reads the captured bytes and repeats validation. Compare the completion's source, contract and gold digests with the replay before downstream use. Exact create retries use the same job. A correction produces a new immutable job. An organization import can explicitly select an existing dataset. Delivery still requires its own exact output selection. A separate ordinary inline or connector import remains available for independently authored contracts.

## Limits and trust

The existing input, row, column, workbook and PDF limits apply. Inspection samples up to five rows per table or worksheet, clips cells at 200 Unicode code points and reports an issue if the sample set exceeds 512 KiB. JSON scans for additional keys beyond the sample. An authorization recheck precedes private writes and result release. The mapping operations share ten requests per minute per actor and scope. A stored review record is limited to 2 MiB. Keep receipt IDs private and retain them to resume.

Review responses show up to 50 questions, layout changes, issue examples and dispositions per list. Counts include omitted items. Held rows appear first. A mapping or control failure blocks every row. A row-specific failure identifies the affected rows while withholding the entire output. `totals` are unfiltered diagnostic sums across normalized detail and may say `unavailable`. The independent checks in `controls` determine reconciliation. A workbook control also includes the source sheet and cell. Data sheet and heading changes require review. Column order alone can change safely. Replay compares the accepted layout and reruns all validation, with no model or remapping.

The host supplies trusted identity, current organization authorization and private create-only storage. The local portable example uses an in-memory store for one process. It cannot authenticate an external party or validate that a cited reference is truthful. Hosted authorization uses the same membership checks as ordinary ingestion. Account receipts stay bound to their account. Organization receipts may be reused by a different current member of the same organization. The decision keeps the original approver. Access is checked on each operation, before persistence and before returning the result. A receipt ID never grants access. This feature grants no new access or permission to deliver data.
