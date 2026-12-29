import { CDDL } from "https://esm.sh/@cbortech/cbor@0.27.3/cddl"
import { Encoder } from "https://esm.sh/cbor-x@1.6.0"

// bytes stay a plain byte string (cbor-x would otherwise tag a Uint8Array as a typed array)
const cborEncoder = new Encoder({ tagUint8Array: false, useRecords: false })
import { fileRefSchema } from "../schemas.js"
import { loadDefinitionText } from "./_input.js"

export default {
    name: "cddl",
    type: "schema-language",
    detailsSchema: {
        type: "object",
        oneOf: [{ required: ["rule"] }, { required: ["path", "sha256"] }, { required: ["url", "sha256"] }],
        additionalProperties: false,
        properties: {
            // a type expression, or a file of rules
            rule: { type: "string" },
            url: { type: "string" },
            path: { type: "string" },
            sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
            // other .cddl files whose rules this one uses
            includes: { type: "array", items: fileRefSchema },
            // the rule data must match (default: the first rule)
            root: { type: "string" },
        },
    },
    async load(details, context) {
        const { text, unchecked } = await loadDefinitionText(details, context, "rule")
        if (text == null) {
            return { unchecked }
        }
        const included = []
        for (const include of details.includes ?? []) {
            const loaded = await context.readRef(include)
            if (loaded.bytes == null) {
                return { unchecked: loaded.unchecked }
            }
            included.push(new TextDecoder().decode(loaded.bytes))
        }
        // an inline rule (or a chosen root) is named treaty-rule and put first, which makes it the root rule
        const root = details.rule != null ? `treaty-rule = ${text}\n` : details.root ? `treaty-rule = ${details.root}\n` : ""
        const own = details.rule != null ? "" : text
        return { schema: CDDL.compile([root, own, ...included].join("\n")) }
    },
    parts() {
        return null
    },
    // checks a value an earlier layer decoded (cbor, json, ...), re-encoded as CBOR; hands it on unchanged
    decode(input, definition) {
        const result = definition.schema.validate(cborEncoder.encode(input))
        if (!result.valid) {
            throw new Error(result.errors.map((error) => `${error.path} ${error.message}`).join("; "))
        }
        return input
    },
}
