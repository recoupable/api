import { reviewIngestionMapping } from "@recoupable/ingestion";

// Synthetic, single-process example. A durable host supplies its own authenticated scope and store.
const objects = new Map();
const context = {
  actor: "reviewer",
  scope: "account/reviewer",
  store: {
    read: async key => objects.get(key) ?? null,
    async create(key, bytes) {
      if (objects.has(key)) return false;
      objects.set(key, bytes);
      return true;
    },
  },
};
export const review = request => reviewIngestionMapping(request, context);
