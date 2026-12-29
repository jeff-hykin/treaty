import { parse as parseYamlDocument } from "https://esm.sh/yaml@2.6.1"
import { CelExpression } from "./cel.js"
import { dirname, fromFileUrl, join, isAbsolute } from "jsr:@std/path@1"

// fetched files by their sha256; a hash names exactly one file, so the cache never goes stale
const cacheDir = join(dirname(dirname(fromFileUrl(import.meta.url))), ".cache")

async function readCached(sha256) {
    try {
        return await Deno.readFile(join(cacheDir, sha256))
    } catch {
        return null
    }
}

export const sha256Pattern = /^[0-9a-f]{64}$/

export async function sha256Hex(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

// a !encoding value, as the standard schemas and the checker see it
export const encodingKey = "!encoding"

const encodingTags = ["scalar", "seq", "map"].map((collection) => ({
    tag: "!encoding",
    ...(collection == "scalar" ? {} : { collection }),
    resolve: (value) => ({ [encodingKey]: typeof value?.toJSON == "function" ? value.toJSON() : value }),
}))

// a !cel value, computed by main/cel.js
const celTag = { tag: "!cel", resolve: (value) => new CelExpression(String(value)) }

export function parseYaml(text) {
    return parseYamlDocument(text, { customTags: [...encodingTags, celTag] })
}

/**
 * Reads what a {url|path, sha256} reference points at and checks its hash.
 * @param {{url?: string, path?: string, sha256: string}} ref
 * @param {{baseDir: string, offline: boolean}} context
 * @returns {Promise<{bytes: Uint8Array|null, baseDir: string, where: string, unchecked?: string}>}
 */
export async function readRef(ref, context) {
    if (!sha256Pattern.test(ref.sha256 ?? "")) {
        throw new Error(`sha256 must be 64 lowercase hex characters, got ${JSON.stringify(ref.sha256)}`)
    }
    let bytes, baseDir, where
    if (ref.path != null) {
        const fullPath = isAbsolute(ref.path) ? ref.path : join(context.baseDir, ref.path)
        where = fullPath
        baseDir = dirname(fullPath)
        bytes = await Deno.readFile(fullPath)
    } else if (ref.url != null) {
        where = ref.url
        baseDir = null
        if (context.offline && (await readCached(ref.sha256)) == null) {
            return { bytes: null, baseDir, where, unchecked: `not fetched (--offline): ${ref.url}` }
        }
        bytes = await readCached(ref.sha256)
        if (bytes == null) {
            const response = await fetch(ref.url)
            if (!response.ok) {
                throw new Error(`fetching ${ref.url} gave HTTP ${response.status}`)
            }
            bytes = new Uint8Array(await response.arrayBuffer())
            if ((await sha256Hex(bytes)) == ref.sha256) {
                await Deno.mkdir(cacheDir, { recursive: true })
                await Deno.writeFile(join(cacheDir, ref.sha256), bytes)
            }
        }
    } else {
        throw new Error("a reference needs url or path")
    }
    const actual = await sha256Hex(bytes)
    if (actual != ref.sha256) {
        throw new Error(`hash mismatch for ${where}: file is ${actual}, reference says ${ref.sha256}`)
    }
    return { bytes, baseDir: baseDir ?? context.baseDir, where }
}

export function isRef(value) {
    return value != null && typeof value == "object" && !Array.isArray(value) && ("url" in value || "path" in value)
}
