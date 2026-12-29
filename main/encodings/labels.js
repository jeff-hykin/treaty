// the label encodings: no details; decoding checks the data is that format and hands the decoded value on
import { parse as parseYaml } from "jsr:@std/yaml@1"
import { parse as parseToml } from "jsr:@std/toml@1"
import { XMLParser, XMLValidator } from "https://esm.sh/fast-xml-parser@4.5.0"
import { decode as decodeCbor } from "https://esm.sh/cbor-x@1.6.0"
import { gunzipSync, unzipSync } from "https://esm.sh/fflate@0.8.2"
import { decompress as decompressZstd } from "https://esm.sh/fzstd@0.1.1"
import { decompress as decompressLz4 } from "https://esm.sh/lz4js@0.2.0"
import { toBytes, toText } from "./_input.js"

function label(name, decode) {
    return { name, type: "label", decode: (input) => decode(input) }
}

export default [
    label("json", (input) => JSON.parse(toText(input))),
    label("yaml", (input) => parseYaml(toText(input))),
    label("toml", (input) => parseToml(toText(input))),
    label("xml", (input) => {
        const text = toText(input)
        const valid = XMLValidator.validate(text)
        if (valid !== true) {
            throw new Error(`not XML: ${valid.err.msg} (line ${valid.err.line})`)
        }
        return new XMLParser({ ignoreAttributes: false }).parse(text)
    }),
    label("cbor", (input) => decodeCbor(toBytes(input))),
    label("utf8", (input) => toText(input)),
    label("utf16", (input) => new TextDecoder("utf-16le", { fatal: true }).decode(toBytes(input))),
    label("base64", (input) => {
        const text = toText(input).trim()
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 != 0) {
            throw new Error("not base64")
        }
        return Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
    }),
    // a zip decodes to {file name: bytes}
    label("zip", (input) => unzipSync(toBytes(input))),
    label("gzip", (input) => gunzipSync(toBytes(input))),
    label("zstd", (input) => decompressZstd(toBytes(input))),
    label("lz4", (input) => new Uint8Array(decompressLz4(toBytes(input)))),
]
