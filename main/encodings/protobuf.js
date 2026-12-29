import protobuf from "https://esm.sh/protobufjs@7.4.0"
import { typedFileRefSchema } from "../schemas.js"
import { loadDefinitionText, toBytes } from "./_input.js"

export default {
    name: "protobuf",
    type: "schema-language",
    detailsSchema: typedFileRefSchema,
    async load(details, context) {
        const { text, unchecked } = await loadDefinitionText(details, context)
        if (text == null) {
            return { unchecked }
        }
        const root = protobuf.parse(text, { keepCase: true }).root
        // throws when the message isn't in the file
        const messageType = root.lookupType(details.type)
        return { messageType }
    },
    parts(definition) {
        return definition.messageType ? Object.keys(definition.messageType.fields) : null
    },
    // bytes -> an object of the message's fields
    decode(input, definition) {
        const message = definition.messageType.decode(toBytes(input))
        return definition.messageType.toObject(message, { longs: BigInt, bytes: Uint8Array, defaults: true })
    },
}
