import { checkAgainstSchema, compileSchema, fileRefSchema } from "../schemas.js"
import { loadDefinitionText } from "./_input.js"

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
        const problems = checkAgainstSchema(definition.schema, input)
        if (problems.length) {
            throw new Error(problems.join("; "))
        }
        return input
    },
}
