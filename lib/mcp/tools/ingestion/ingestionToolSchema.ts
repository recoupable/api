import { z } from "zod";
import { ingestionOperationSchema } from "@/lib/ingestion/schemas";
import { mappingRequestSchema } from "@/lib/ingestion/mapping/mappingRequestSchema";

// The SDK advertises a top-level union as an empty object. Keep the public flat arguments,
// describe every variant, and let the shared operation validator check the exact combination.
const variants = z.toJSONSchema(ingestionOperationSchema, { io: "input", target: "draft-7" });
export const ingestionToolSchema = z
  .looseObject({
    action: z.enum(ingestionOperationSchema.options.map(option => option.shape.action.value)),
    organization_id: z.uuid().optional(),
    request: mappingRequestSchema.optional(),
  })
  .meta({ oneOf: variants.oneOf ?? variants.anyOf });
