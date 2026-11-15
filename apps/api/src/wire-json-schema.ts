import { htmlValueSchema, htmlValuesSchema } from "@webcg/contracts";
import { z } from "zod";

// htmlValuesSchema deliberately preserves own prototype-like keys. Its custom
// parser has one explicit wire representation; other unrepresentable types fail.
const { $schema: valueDialect, ...htmlValueJson } = z.toJSONSchema(
  htmlValueSchema,
  { target: "draft-2020-12" },
);
void valueDialect;
const htmlValuesJson = {
  type: "object" as const,
  maxProperties: 200,
  propertyNames: { type: "string" as const, minLength: 1, maxLength: 160 },
  additionalProperties: htmlValueJson,
};
export const jsonSchema = (
  schema: z.ZodType,
  io: "input" | "output" = "output",
) => {
  const { $schema, ...value } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    unrepresentable: (ctx) =>
      ctx.zodSchema === htmlValuesSchema.def.out ? htmlValuesJson : "throw",
    override: (ctx) => {
      if (ctx.zodSchema === htmlValuesSchema)
        Object.assign(ctx.jsonSchema, htmlValuesJson);
    },
  });
  void $schema;
  return value;
};
