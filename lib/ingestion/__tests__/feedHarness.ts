import { vi } from "vitest";
import type { ArtifactStore } from "../types";
import { createIngestionFeed } from "../feeds/createIngestionFeed";
import { actor } from "./feedFixtures";

export function feedHarness() {
  const objects = new Map<string, Uint8Array>();
  const store: ArtifactStore = {
    async read(path) {
      return objects.has(path) ? Buffer.from(objects.get(path)!) : null;
    },
    async create(path, bytes) {
      if (objects.has(path)) return false;
      objects.set(path, Buffer.from(bytes));
      return true;
    },
  };
  let allowed = true;
  let time = "2026-01-05T12:00:00Z";
  const authorize = vi.fn(async (id: string, organization?: string) => {
    const account = id.toLowerCase();
    if (!allowed || (organization && account !== actor)) throw new Error("Access denied");
    return organization ? `organization/${organization.toLowerCase()}` : `account/${account}`;
  });
  const open = (id = actor, organization?: string) =>
    createIngestionFeed({ store, authorize, now: () => new Date(time) }, id, organization);
  return {
    open,
    store,
    objects,
    authorize,
    allow: (value: boolean) => {
      allowed = value;
    },
    at: (value: string) => {
      time = value;
    },
  };
}
