import { checkAgainstSchema, compileSchema, fileRefSchema } from "../schemas.js"
import { loadDefinitionText } from "./_input.js"

// LCM's int64 and CBOR's big integers arrive as BigInt, which JSON Schema has no type for: check them as numbers
// when they fit, and as a string (so `type: integer` fails loudly) when they don't
function withSafeIntegers(value) {
    if (typeof value == "bigint") {
        return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString()
    }
    if (Array.isArray(value)) {
        return value.map(withSafeIntegers)
    }
    if (value != null && typeof value == "object" && !(value instanceof Uint8Array)) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withSafeIntegers(item)]))
    }
    return value
}

export default {
    name: "json-schema",
    type: "schema-language",
    detailsSchema: {
        oneOf: [
            { type: "object", required: ["schema"], additionalProperties: false, properties: { schema: { type: "object" } } },
            fileRefSchema,
        ],
    },
    async load(details, context) {
        let schema = details.schema
        if (schema == null) {
            const { text, unchecked } = await loadDefinitionText(details, context)
            if (text == null) {
                return { unchecked }
            }
            schema = JSON.parse(text)
        }
        compileSchema(schema)
        return { schema }
    },
    parts(definition) {
        return definition.schema?.properties ? Object.keys(definition.schema.properties) : null
    },
    // checks a value (a json, yaml, toml or cbor layer's output); hands it on unchanged
    decode(input, definition) {
        const problems = checkAgainstSchema(definition.schema, withSafeIntegers(input))
        if (problems.length) {
            throw new Error(problems.join("; "))
        }
        return input
    },
}
