import KaitaiStructCompiler from "https://esm.sh/kaitai-struct-compiler@0.11.0"
import KaitaiStream from "https://esm.sh/kaitai-struct@0.11.0/KaitaiStream.js"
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
    return Object.fromEntries(Object.entries(value).filter(([key]) => !internalKeys.has(key) && !key.startsWith("_")).map(([key, item]) => [key, plain(item)]))
}

const className = (id) => id.replace(/(^|_)(\w)/g, (_, __, letter) => letter.toUpperCase())

/** runs the compiler's AMD modules (one per .ksy) and returns the main one's exports */
function loadCompiled(files, mainFile) {
    const loaded = new Map()
    const load = (fileName) => {
        if (loaded.has(fileName)) {
            return loaded.get(fileName)
        }
        const exports = {}
        loaded.set(fileName, exports)
        const define = (dependencies, factory) => {
            factory(...dependencies.map((dependency) => {
                if (dependency == "exports") {
                    return exports
                }
                if (dependency == "kaitai-struct/KaitaiStream") {
                    return KaitaiStream
                }
                return load(`${dependency.replace(/^\.\//, "")}.js`)
            }))
        }
        define.amd = true
        new Function("define", files[fileName])(define)
        return exports
    }
    return load(mainFile)
}

export default {
    name: "kaitai",
    type: "schema-language",
    detailsSchema: {
        ...fileRefSchema,
        properties: {
            ...fileRefSchema.properties,
            // the .ksy files its meta.imports name, matched by file name
            includes: { type: "array", items: fileRefSchema },
        },
    },
    async load(details, context) {
        const { text, unchecked } = await loadDefinitionText(details, context)
        if (text == null) {
            return { unchecked }
        }
        const imported = {}
        for (const include of details.includes ?? []) {
            const loaded = await context.readRef(include)
            if (loaded.bytes == null) {
                return { unchecked: loaded.unchecked }
            }
            const ksy = parseYaml(new TextDecoder().decode(loaded.bytes))
            imported[ksy.meta.id] = ksy
        }
        const importer = {
            importYaml: (name) => {
                const id = name.split("/").at(-1)
                return imported[id] ? Promise.resolve(imported[id]) : Promise.reject(new Error(`${name} is imported but not in includes`))
            },
        }
        const ksy = parseYaml(text)
        const compiled = await KaitaiStructCompiler.compile("javascript", ksy, importer, false)
        const name = className(ksy.meta.id)
        const parserClass = loadCompiled(compiled, `${name}.js`)[name]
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
