import KaitaiStructCompiler from "https://esm.sh/kaitai-struct-compiler@0.10.0"
import KaitaiStream from "https://esm.sh/kaitai-struct@0.10.0/KaitaiStream.js"
import { parse as parseYaml } from "jsr:@std/yaml@1"
import { fileRefSchema } from "../schemas.js"
import { loadDefinitionText, toBytes } from "./_input.js"

// the compiled parser's own bookkeeping, not data
const internalKeys = new Set(["_io", "_parent", "_root", "_debug"])

function plain(value) {
    if (value instanceof Uint8Array || value == null || typeof value != "object") {
        return value
    }
    if (Array.isArray(value)) {
        return value.map(plain)
    }
    return Object.fromEntries(Object.entries(value).filter(([key]) => !internalKeys.has(key)).map(([key, item]) => [key, plain(item)]))
}

export default {
    name: "kaitai",
    type: "schema-language",
    detailsSchema: fileRefSchema,
    async load(details, context) {
        const { text, unchecked } = await loadDefinitionText(details, context)
        if (text == null) {
            return { unchecked }
        }
        const ksy = parseYaml(text)
        const compiled = await new KaitaiStructCompiler().compile("javascript", ksy, null, false)
        const mainFile = `${ksy.meta.id.replace(/(^|_)(\w)/g, (_, __, letter) => letter.toUpperCase())}.js`
        const code = compiled[mainFile] ?? Object.values(compiled)[0]
        let parserClass
        // the generated file is UMD; give it an AMD define that hands it the runtime
        const define = (_dependencies, factory) => {
            parserClass = factory(KaitaiStream)
        }
        define.amd = true
        new Function("define", code)(define)
        return { parserClass, seq: (ksy.seq ?? []).map((entry) => entry.id) }
    },
    parts(definition) {
        return definition.seq ?? null
    },
    // bytes -> an object of the .ksy's seq (and instances, once read)
    decode(input, definition) {
        const stream = new KaitaiStream(toBytes(input))
        const parsed = new definition.parserClass(stream)
        if (!stream.isEof()) {
            throw new Error(`${stream.size - stream.pos} bytes left over`)
        }
        return plain(parsed)
    },
}
