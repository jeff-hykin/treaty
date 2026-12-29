// Runs data through a compiled encoding (from check.js), layer by layer.
import { describe } from "./encodings/_input.js"

/**
 * @returns {any} the value after every layer; throws when the data does not conform
 */
export function decodeWith(node, input, notes) {
    if (node == null) {
        notes.push("an encoding with errors was skipped")
        return input
    }
    switch (node.kind) {
        case "name":
            return decodeWith(node.compiled?.node, input, notes)
        case "builtin": {
            if (node.definition.unchecked) {
                notes.push(`${node.path}: not checked (${node.definition.unchecked})`)
                return input
            }
            if (node.module.dataUnchecked) {
                notes.push(`${node.path}: ${node.module.dataUnchecked}`)
            }
            try {
                return node.module.decode(input, node.definition)
            } catch (error) {
                throw new Error(`${node.path} (${node.module.name}): ${error.message}`)
            }
        }
        case "file": {
            const { file, where, definition } = node.loaded
            if (file.kind == "unenforced") {
                notes.push(`${node.path}: ${where} is unenforced, not checked`)
                return input
            }
            if (!definition) {
                notes.push(`${node.path}: ${where} has no definition to check against`)
                return input
            }
            return decodeWith({ kind: "builtin", module: definition.module, definition: definition.definition, path: `${node.path} (${where})` }, input, notes)
        }
        case "one_of": {
            const failures = []
            for (const choice of node.choices) {
                const choiceNotes = []
                try {
                    const value = decodeWith(choice, input, choiceNotes)
                    notes.push(...choiceNotes)
                    return value
                } catch (error) {
                    failures.push(error.message)
                }
            }
            throw new Error(`${node.path}: no choice accepts it (${failures.join(" | ")})`)
        }
        case "list": {
            let value = input
            for (const item of node.items) {
                if (item?.kind == "at") {
                    applyAt(item, value, notes)
                } else {
                    value = decodeWith(item, value, notes)
                }
            }
            return value
        }
    }
    throw new Error(`unknown node kind ${node.kind}`)
}

function applyAt(item, value, notes) {
    let part = value
    for (const piece of item.located ?? item.address) {
        // "#" steps into a tagged value (a CBOR tag) to what it tags
        if (piece == "#" && part != null && typeof part == "object" && "tag" in part && "value" in part) {
            part = part.value
            continue
        }
        const found = part instanceof Map ? part.has(piece) : part != null && typeof part == "object" && !(part instanceof Uint8Array) && piece in part
        if (!found) {
            notes.push(`${item.path}: "${piece}" is not a key of the value here (${describe(part)}), not checked`)
            return
        }
        part = part instanceof Map ? part.get(piece) : part[piece]
    }
    try {
        decodeWith(item.node, part, notes)
    } catch (error) {
        throw new Error(`${item.path} (at ${item.address.join(".")}): ${error.message}`)
    }
}
