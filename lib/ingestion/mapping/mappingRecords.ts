import { hashIngestionBytes } from "../hashIngestionBytes";
import { writeIngestionArtifact } from "../writeIngestionArtifact";
import type {
  ArtifactStore,
  IngestionDependencies,
  IngestionFormat,
  PipelineEvidence,
} from "../types";
import type { draftIngestionMapping } from "./draftIngestionMapping";
import type { MappingRequest, MappingTarget } from "./mappingRequestSchema";
import type { evaluateMappingRun } from "./evaluateMappingRun";

/** The host supplies trusted identity and private storage separately from the untrusted request. */
export interface MappingContext {
  actor: string;
  scope: string;
  store: ArtifactStore;
  acquire?: IngestionDependencies["acquire"];
  recheck?: () => Promise<void>;
}
interface SourceSnapshot {
  filename: string;
  format: IngestionFormat;
  source_sha256: string;
  job_id?: string;
  connector_id?: string;
}
export interface RunSummary {
  rows_read: number;
  rows_held: number;
  totals: Record<string, string>;
  controls: PipelineEvidence["controls"];
}
export type Proposal = ReturnType<typeof draftIngestionMapping> & {
  actor: string;
  decision: "propose" | "revise";
  source_id: string;
  target: MappingTarget;
  parent_run_id?: string;
  reason?: string;
};
interface MappingRecords {
  source: SourceSnapshot;
  proposal: Proposal;
  run: Awaited<ReturnType<typeof evaluateMappingRun>> & {
    source_id: string;
    proposal_id: string;
    acceptance_id?: string;
  };
  acceptance: Extract<MappingRequest, { operation: "accept" }> & {
    actor: string;
    decision: "accept";
    proposal_id: string;
    source_id: string;
    version: string;
    contract_sha256: string;
    engine_version: string;
  };
}
export type ReviewStore = ReturnType<typeof mappingRecords>;
const maxBytes = 2 * 1024 * 1024;

/** One create-only, content-addressed record per reviewed input, version, run and decision. */
export function mappingRecords({ scope, actor, store, recheck }: MappingContext) {
  if (
    typeof actor !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(actor) ||
    !/^(account|organization)\/[a-zA-Z0-9_-]{1,128}$/.test(scope) ||
    (scope.startsWith("account/") && scope.slice(8).toLowerCase() !== actor.toLowerCase())
  )
    throw new Error("Invalid scope");
  const key = (kind: keyof MappingRecords, id: string) =>
    scope + "/mappings/" + kind + "/" + id + ".json";
  return {
    async write<K extends keyof MappingRecords>(kind: K, value: MappingRecords[K]) {
      const bytes = Buffer.from(JSON.stringify({ schema_version: 1, scope, kind, value }));
      if (bytes.length > maxBytes) throw new Error("Mapping record size limit");
      const id = hashIngestionBytes(bytes);
      await recheck?.();
      await writeIngestionArtifact(store, key(kind, id), bytes);
      return id;
    },
    async read<K extends keyof MappingRecords>(kind: K, id: string): Promise<MappingRecords[K]> {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Mapping record not found");
      const bytes = await store.read(key(kind, id));
      if (!bytes) throw new Error("Mapping record not found");
      if (bytes.length > maxBytes || hashIngestionBytes(bytes) !== id)
        throw new Error("Mapping integrity check failed");
      const record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (record.schema_version !== 1 || record.kind !== kind || record.scope !== scope)
        throw new Error("Mapping record not found");
      return record.value;
    },
  };
}
