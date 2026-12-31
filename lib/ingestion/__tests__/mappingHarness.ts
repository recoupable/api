import { vi } from "vitest";
import { reviewIngestionMapping, type MappingRequest } from "../portableIngestion";
import type { IngestionDependencies, IngestionFormat } from "../types";

export const owner = "11111111-1111-4111-8111-111111111111";
export const other = "22222222-2222-4222-8222-222222222222";
export const organization = "33333333-3333-4333-8333-333333333333";

export function mappingHarness() {
  const objects = new Map<string, Uint8Array>();
  const deps: IngestionDependencies = {
    authorize: vi.fn(async (actor, org) => {
      if (org && (org !== organization || actor !== owner)) throw new Error("Access denied");
      return org ? "organization/" + org : "account/" + actor;
    }),
    store: {
      read: vi.fn(async key => objects.get(key) ?? null),
      create: vi.fn(async (key, bytes) => {
        if (objects.has(key)) return false;
        objects.set(key, bytes);
        return true;
      }),
    },
    limit: vi.fn(async () => undefined),
    catalog: vi.fn(async () => ({})),
    dispatch: vi.fn(async () => undefined),
    deliver: vi.fn(async () => ({ committed: false, rows: 0 })),
    acquire: vi.fn(async () => {
      throw new Error("No connector");
    }),
  };
  const context = { actor: owner, scope: "account/" + owner, store: deps.store };
  const inline = (text: string | Uint8Array, format: IngestionFormat = "csv") => ({
    kind: "inline" as const,
    filename: "synthetic." + format,
    format,
    content_base64: Buffer.from(text).toString("base64"),
  });
  const review = <const Request extends Pick<MappingRequest, "operation">>(request: Request) =>
    reviewIngestionMapping(request, context);
  return { objects, deps, context, inline, review };
}
