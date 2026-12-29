import { CDDL } from "https://esm.sh/@cbortech/cbor@0.27.3/cddl"
import { encode as encodeCbor } from "https://esm.sh/cbor-x@1.6.0"
import { fileRefSchema } from "../schemas.js"
import { loadDefinitionText } from "./_input.js"

export default {
    name: "cddl",
    type: "schema-language",
    detailsSchema: {
        oneOf: [
            { type: "object", required: ["rule"], additionalProperties: false, properties: { rule: { type: "string" } } },
            fileRefSchema,
        ],
    },
    async load(details, context) {
        const { text, unchecked } = await loadDefinitionText(details, context, "rule")
        if (text == null) {
            return { unchecked }
        }
        // an inline rule is a type expression; name it so it is the root rule
        return { schema: CDDL.compile(details.rule != null ? `treaty-rule = ${text}` : text) }
    },
    parts() {
        return null
    },
    // checks a value an earlier layer decoded (cbor, json, ...), re-encoded as CBOR; hands it on unchanged
    decode(input, definition) {
        const result = definition.schema.validate(encodeCbor(input))
        if (!result.valid) {
            throw new Error(result.errors.map((error) => `${error.path} ${error.message}`).join("; "))
        }
        return input
    },
}
