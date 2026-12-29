// LCM (https://lcm-proj.github.io/lcm/content/lcm-type-ref.html): parses .lcm files, computes fingerprints,
// decodes LCM bytes into an object.
import { fileRefSchema } from "../schemas.js"
import { toBytes } from "./_input.js"

const primitiveSizes = { int8_t: 1, int16_t: 2, int32_t: 4, int64_t: 8, float: 4, double: 8, byte: 1, boolean: 1 }
const isPrimitive = (typeName) => typeName in primitiveSizes || typeName == "string"
const mask64 = (1n << 64n) - 1n

/** @returns {Map<string, {package: string, name: string, fields: Array}>} keyed by "package.Name" */
export function parseLcm(text) {
    const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    const packageName = withoutComments.match(/\bpackage\s+([\w.]+)\s*;/)?.[1] ?? ""
    const structs = new Map()
    for (const match of withoutComments.matchAll(/\bstruct\s+(\w+)\s*\{([^}]*)\}/g)) {
        const [, name, body] = match
        const fields = []
        for (const rawStatement of body.split(";")) {
            const statement = rawStatement.trim()
            if (!statement || statement.startsWith("const ")) {
                continue
            }
            const fieldMatch = statement.match(/^([\w.]+)\s+(\w+)\s*((?:\[\s*\w+\s*\]\s*)*)$/)
            if (!fieldMatch) {
                throw new Error(`can't read LCM field "${statement}" in struct ${name}`)
            }
            const [, typeName, fieldName, dimsText] = fieldMatch
            const dims = [...dimsText.matchAll(/\[\s*(\w+)\s*\]/g)].map(([, size]) =>
                /^\d+$/.test(size) ? { mode: 0, size } : { mode: 1, size }
            )
            const qualifiedType = isPrimitive(typeName) || typeName.includes(".") ? typeName : `${packageName}.${typeName}`
            fields.push({ name: fieldName, type: qualifiedType, dims })
        }
        structs.set(packageName ? `${packageName}.${name}` : name, { package: packageName, name, fields })
    }
    if (structs.size == 0) {
        throw new Error("no LCM struct found")
    }
    return structs
}

function hashUpdate(value, character) {
    // lcm-gen: v = ((v<<8) ^ (v>>55)) + c, with v an int64_t (so >> copies the sign bit) and c a signed char
    const signedChar = character > 127 ? character - 256 : character
    const signedValue = value >= 1n << 63n ? value - (1n << 64n) : value
    return ((((value << 8n) & mask64) ^ ((signedValue >> 55n) & mask64)) + BigInt(signedChar)) & mask64
}

function hashString(value, text) {
    value = hashUpdate(value, text.length)
    for (const character of new TextEncoder().encode(text)) {
        value = hashUpdate(value, character)
    }
    return value
}

function baseHash(struct) {
    let value = 0x12345678n
    for (const field of struct.fields) {
        value = hashString(value, field.name)
        if (isPrimitive(field.type)) {
            value = hashString(value, field.type)
        }
        value = hashUpdate(value, field.dims.length)
        for (const dim of field.dims) {
            value = hashUpdate(value, dim.mode)
            value = hashString(value, dim.size)
        }
    }
    return value
}

export function fingerprint(typeName, structs, parents = []) {
    if (parents.includes(typeName)) {
        return 0n
    }
    const struct = structs.get(typeName)
    if (!struct) {
        throw new Error(`LCM type ${typeName} is not defined (add its .lcm to includes)`)
    }
    let value = baseHash(struct)
    for (const field of struct.fields) {
        if (!isPrimitive(field.type)) {
            value = (value + fingerprint(field.type, structs, [...parents, typeName])) & mask64
        }
    }
    return (((value << 1n) & mask64) + (value >> 63n)) & mask64
}

function decodeStruct(reader, typeName, structs) {
    const struct = structs.get(typeName)
    if (!struct) {
        throw new Error(`LCM type ${typeName} is not defined (add its .lcm to includes)`)
    }
    const result = {}
    for (const field of struct.fields) {
        const sizes = field.dims.map((dim) => (dim.mode == 0 ? Number(dim.size) : Number(result[dim.size])))
        const readArray = (depth) => {
            if (depth == sizes.length) {
                return readOne(reader, field.type, structs)
            }
            if (field.type == "byte" && depth == sizes.length - 1) {
                return reader.bytes(sizes[depth])
            }
            return Array.from({ length: sizes[depth] }, () => readArray(depth + 1))
        }
        result[field.name] = readArray(0)
    }
    return result
}

function readOne(reader, typeName, structs) {
    switch (typeName) {
        case "int8_t": return reader.view((view, offset) => view.getInt8(offset), 1)
        case "int16_t": return reader.view((view, offset) => view.getInt16(offset), 2)
        case "int32_t": return reader.view((view, offset) => view.getInt32(offset), 4)
        case "int64_t": return reader.view((view, offset) => view.getBigInt64(offset), 8)
        case "float": return reader.view((view, offset) => view.getFloat32(offset), 4)
        case "double": return reader.view((view, offset) => view.getFloat64(offset), 8)
        case "byte": return reader.view((view, offset) => view.getUint8(offset), 1)
        case "boolean": {
            const value = reader.view((view, offset) => view.getInt8(offset), 1)
            if (value != 0 && value != 1) {
                throw new Error(`boolean byte is ${value}, not 0 or 1`)
            }
            return value == 1
        }
        case "string": {
            const length = reader.view((view, offset) => view.getInt32(offset), 4)
            const bytes = reader.bytes(length)
            if (length < 1 || bytes[length - 1] != 0) {
                throw new Error("LCM string is not NUL-terminated")
            }
            return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length - 1))
        }
        default: return decodeStruct(reader, typeName, structs)
    }
}

function makeReader(bytes) {
    const dataView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let offset = 0
    const need = (count) => {
        if (offset + count > bytes.length) {
            throw new Error(`LCM data ended early (wanted ${count} bytes at offset ${offset} of ${bytes.length})`)
        }
    }
    return {
        view(read, count) {
            need(count)
            const value = read(dataView, offset)
            offset += count
            return value
        },
        bytes(count) {
            need(count)
            const slice = bytes.subarray(offset, offset + count)
            offset += count
            return slice
        },
        get remaining() {
            return bytes.length - offset
        },
    }
}

export default {
    name: "lcm",
    type: "schema-language",
    detailsSchema: {
        ...fileRefSchema,
        properties: {
            ...fileRefSchema.properties,
            // other .lcm files the struct's fields refer to
            includes: { type: "array", items: fileRefSchema },
        },
    },
    async load(details, context) {
        const files = [details, ...(details.includes ?? [])]
        const structs = new Map()
        let mainType = null
        for (const file of files) {
            const loaded = await context.readRef(file)
            if (loaded.bytes == null) {
                return { unchecked: loaded.unchecked }
            }
            const parsed = parseLcm(new TextDecoder().decode(loaded.bytes))
            if (mainType == null) {
                mainType = [...parsed.keys()][0]
            }
            for (const [name, struct] of parsed) {
                structs.set(name, struct)
            }
        }
        return { structs, mainType }
    },
    parts(definition) {
        return definition.structs?.get(definition.mainType)?.fields.map((field) => field.name) ?? null
    },
    // bytes -> an object of the struct's fields (int64 as BigInt, byte arrays as bytes)
    decode(input, definition) {
        const bytes = toBytes(input)
        const reader = makeReader(bytes)
        const expected = fingerprint(definition.mainType, definition.structs)
        const actual = reader.view((view, offset) => view.getBigUint64(offset), 8)
        if (actual != expected) {
            throw new Error(`LCM fingerprint is ${actual.toString(16)}, ${definition.mainType} is ${expected.toString(16)}`)
        }
        const value = decodeStruct(reader, definition.mainType, definition.structs)
        if (reader.remaining != 0) {
            throw new Error(`${reader.remaining} bytes left over after ${definition.mainType}`)
        }
        return value
    },
}
