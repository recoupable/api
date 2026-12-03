import Decimal from "decimal.js";

/** Precision covers normalized numeric bounds and sums over the maximum row count. */
export const IngestionDecimal = Decimal.clone({ precision: 150 });
