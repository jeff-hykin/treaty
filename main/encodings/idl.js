// OMG IDL: no JS IDL parser or CDR decoder exists yet, so only the file's hash and the type name's presence are checked
import { typedFileRefSchema } from "../schemas.js"
import { loadDefinitionText } from "./_input.js"

function idlEncoding(name) {
    return {
        name,
        type: "schema-language",
        detailsSchema: typedFileRefSchema,
        async load(details, context) {
            const { text, unchecked } = await loadDefinitionText(details, context)
            if (text == null) {
                return { unchecked }
            }
            const shortName = details.type.split("::").at(-1)
            if (!new RegExp(`\\b(struct|union|enum|typedef)\\b[^;{]*\\b${shortName}\\b`).test(text)) {
                throw new Error(`type ${details.type} not found in the IDL file`)
            }
            return {}
        },
        parts() {
            return null
        },
        decode(input) {
            return input
        },
        dataUnchecked: `${name} data is not checked yet (no JS IDL/CDR decoder)`,
    }
}

export default [idlEncoding("idl-cdr"), idlEncoding("idl-xcdr2")]
