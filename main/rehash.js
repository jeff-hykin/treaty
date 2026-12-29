// Rewrites the sha256 beside every `path:` reference in YAML files to the file's current hash, repeating until
// nothing changes (a library's hash changes when a file it references does). url references are left alone.
import { dirname, join, resolve } from "jsr:@std/path@1"
import { walk } from "jsr:@std/fs@1/walk"
import { sha256Hex } from "./refs.js"

// `path: x, sha256: y` (flow) or `path: x` then `sha256: y` on the next line (block)
const pathRefPattern = /(\bpath:\s*['"]?)([^,'"\n}]+?)(['"]?\s*(?:,|\n\s*)\s*sha256:\s*['"]?)([0-9a-fA-Fx.]+|[A-Z_]+)/g

/** @returns {Promise<string[]>} the files it changed */
export async function rehash(roots) {
    const files = []
    for (const root of roots) {
        const stat = await Deno.stat(root)
        if (stat.isFile) {
            files.push(resolve(root))
            continue
        }
        for await (const entry of walk(root, { exts: [".yaml", ".yml"], skip: [/\/\.cache\//, /\/\.git\//] })) {
            files.push(resolve(entry.path))
        }
    }
    const changed = new Set()
    for (let pass = 0; pass < 20; pass++) {
        let anyChange = false
        for (const file of files) {
            const text = await Deno.readTextFile(file)
            const replacements = []
            for (const match of text.matchAll(pathRefPattern)) {
                const [whole, before, refPath, between, oldHash] = match
                let hash
                try {
                    hash = await sha256Hex(await Deno.readFile(join(dirname(file), refPath.trim())))
                } catch {
                    continue
                }
                if (hash != oldHash) {
                    replacements.push([match.index, whole, before + refPath + between + hash])
                }
            }
            if (replacements.length) {
                let updated = text
                for (const [index, whole, replacement] of replacements.reverse()) {
                    updated = updated.slice(0, index) + replacement + updated.slice(index + whole.length)
                }
                await Deno.writeTextFile(file, updated)
                changed.add(file)
                anyChange = true
            }
        }
        if (!anyChange) {
            break
        }
    }
    return [...changed]
}
