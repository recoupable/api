import type { IngestionDependencies } from "../types";
import type { createFeedStore } from "./createFeedStore";
import type { Registration } from "./feedSchemas";
import type { FeedEvent, Receipt } from "./feedEventSchemas";

export type FeedDependencies = Pick<IngestionDependencies, "store" | "authorize"> & {
  now?: () => Date;
};
export interface FeedContext {
  scope: string;
  registration: Registration;
  registration_sha256: string;
  store: ReturnType<typeof createFeedStore>;
  recheck(): Promise<void>;
  now(): Date;
}
export interface Period {
  period: string;
  due_at: string;
  missing_at: string;
}
export interface SourceRequest {
  scope: string;
  source_id: string;
  feed_id: string;
  period: string;
}
export type LookupOccurrence = (request: SourceRequest) => Promise<unknown>;
export type ReadPage = (
  request: SourceRequest & {
    source_version: string;
    revision: number;
    page: number;
    bytes: number;
    sha256: string;
  },
) => Promise<Uint8Array>;

export interface Delivery {
  event: FeedEvent;
  via: Receipt["via"];
}
export interface Occurrence extends Receipt {
  path: string;
}
