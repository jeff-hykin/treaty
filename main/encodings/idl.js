// OMG IDL, read with Foxglove's parser and CDR reader. idl-cdr = classic CDR (XCDR1), idl-xcdr2 = XCDR2;
// the 4-byte encapsulation header at the front of the data says which one a message is.
import parser from "https://esm.sh/@foxglove/omgidl-parser@1.2.2"
import { MessageReader } from "https://esm.sh/@foxglove/omgidl-serialization@1.2.5"
import { EncapsulationKind } from "https://esm.sh/@foxglove/cdr@3.5.1"
import { typedFileRefSchema } from "../schemas.js"
import { loadDefinitionText, toBytes } from "./_input.js"

const { parseIDL } = parser

const cdrKinds = ["CDR_BE", "CDR_LE", "PL_CDR_BE", "PL_CDR_LE"]
const xcdr2Kinds = [
    "CDR2_BE", "CDR2_LE", "PL_CDR2_BE", "PL_CDR2_LE", "DELIMITED_CDR2_BE", "DELIMITED_CDR2_LE",
    "RTPS_CDR2_BE", "RTPS_CDR2_LE", "RTPS_DELIMITED_CDR2_BE", "RTPS_DELIMITED_CDR2_LE", "RTPS_PL_CDR2_BE", "RTPS_PL_CDR2_LE",
]

function idlEncoding(name, allowedKinds) {
    const allowed = new Set(allowedKinds.map((kind) => EncapsulationKind[kind]))
    return {
        name,
        type: "schema-language",
        detailsSchema: typedFileRefSchema,
        async load(details, context) {
            const { text, unchecked } = await loadDefinitionText(details, context)
            if (text == null) {
                return { unchecked }
            }
            const definitions = parseIDL(text)
            const struct = definitions.find((definition) => definition.name == details.type)
            if (!struct) {
                throw new Error(`type ${details.type} not found (the file defines ${definitions.map((definition) => definition.name).join(", ")})`)
            }
            return { reader: new MessageReader(details.type, definitions), struct }
        },
        parts(definition) {
            return definition.struct?.definitions?.filter((member) => !member.isConstant).map((member) => member.name) ?? null
        },
        // bytes (encapsulation header + body) -> an object of the type's fields
        decode(input, definition) {
            const bytes = toBytes(input)
            if (bytes.length < 4) {
                throw new Error("too short for a CDR encapsulation header")
            }
            if (!allowed.has(bytes[1])) {
                throw new Error(`encapsulation kind ${EncapsulationKind[bytes[1]] ?? bytes[1]} is not ${name} (expected one of ${allowedKinds.join(", ")})`)
            }
            return definition.reader.readMessage(bytes)
        },
    }
}

export default [idlEncoding("idl-cdr", cdrKinds), idlEncoding("idl-xcdr2", xcdr2Kinds)]
