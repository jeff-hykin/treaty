// helpers for turning one layer's output into the next layer's input

export function toBytes(input) {
    if (input instanceof Uint8Array) {
        return input
    }
    if (typeof input == "string") {
        return new TextEncoder().encode(input)
    }
    throw new Error(`expected bytes, got ${describe(input)}`)
}

export function toText(input) {
    if (typeof input == "string") {
        return input
    }
    if (input instanceof Uint8Array) {
        return new TextDecoder("utf-8", { fatal: true }).decode(input)
    }
    throw new Error(`expected text, got ${describe(input)}`)
}

export function describe(value) {
    if (value instanceof Uint8Array) {
        return `${value.length} bytes`
    }
    if (Array.isArray(value)) {
        return "a list"
    }
    return value === null ? "null" : typeof value
}

/** loads a schema language's definition file, or its inline text from `inlineKey` */
export async function loadDefinitionText(details, context, inlineKey) {
    if (inlineKey && details[inlineKey] != null) {
        return { text: details[inlineKey] }
    }
    const loaded = await context.readRef(details)
    if (loaded.bytes == null) {
        return { text: null, unchecked: loaded.unchecked }
    }
    return { text: new TextDecoder().decode(loaded.bytes), baseDir: loaded.baseDir }
}
