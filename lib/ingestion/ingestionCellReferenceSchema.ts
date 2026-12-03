import { z } from "zod";
export const ingestionCellReferenceSchema = z
  .string()
  .regex(/^(?:[A-Z]|[AB][A-Z]|C[A-V])[1-9]\d{0,6}$/)
  .refine(
    cell => Number(cell.replace(/^[A-Z]+/, "")) <= 1048576,
    "Control cell exceeds worksheet bounds",
  );
