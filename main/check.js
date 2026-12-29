// Checks a program file and compiles its encodings into nodes that main/data.js can run data through.
import { dirname, resolve } from "jsr:@std/path@1"
import { builtins } from "./encodings/index.js"
import { encodingKey, isRef, parseYaml, readRef, sha256Hex } from "./refs.js"
import { checkAgainstSchema, semverPattern } from "./schemas.js"

const repoRoot = resolve(dirname(new URL(import.meta.url).pathname), "..")
const standardSchema = JSON.parse(await Deno.readTextFile(`${repoRoot}/standards/standard.schema.json`))
const encodingSchema = JSON.parse(await Deno.readTextFile(`${repoRoot}/encodings/encoding.schema.json`))

const programSchema = {
    type: "object",
    required: ["name", "version", "follows"],
    additionalProperties: false,
    properties: {
        name: { type: "string", minLength: 1 },
        version: { type: "string", pattern: semverPattern.source },
        follows: {
            type: "array",
            items: { type: "object", minProperties: 1, maxProperties: 1 },
        },
        encodings: { type: "object" },
        standards: {
            type: "object",
            additionalProperties: {
                type: "object",
                required: ["sha256"],
                oneOf: [{ required: ["url"] }, { required: ["path"] }],
                additionalProperties: false,
                properties: { url: { type: "string" }, path: { type: "string" }, sha256: { type: "string" } },
            },
        },
    },
}

const followsKeyPattern = /^(.+)@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/

/**
 * @param {string} programPath
 * @param {{offline?: boolean}} options
 * @returns {Promise<{errors: string[], notes: string[], table: Map<string, any>}>} table: compiled encodings table entries
 */
export async function checkProgram(programPath, { offline = false } = {}) {
    const errors = []
    const notes = []
    const baseDir = dirname(resolve(programPath))
    const context = {
        baseDir,
        offline,
        readRef: (ref) => readRef(ref, { baseDir, offline }),
    }

    let program
    try {
        program = parseYaml(await Deno.readTextFile(programPath))
    } catch (error) {
        return { errors: [`can't parse ${programPath}: ${error.message}`], notes, table: new Map() }
    }
    for (const problem of checkAgainstSchema(programSchema, program)) {
        errors.push(`program file: ${problem}`)
    }
    if (errors.length) {
        return { errors, notes, table: new Map() }
    }

    const compiler = makeCompiler({ table: program.encodings ?? {}, context, errors, notes })
    for (const name of Object.keys(program.encodings ?? {})) {
        if (builtins.has(name)) {
            errors.push(`encodings.${name}: "${name}" is a built-in encoding name`)
            continue
        }
        await compiler.compileTableEntry(name)
    }

    const standards = program.standards ?? {}
    const usedStandards = new Set()
    for (const [index, entry] of program.follows.entries()) {
        const [key, details] = Object.entries(entry)[0]
        const where = `follows[${index}].${key}`
        const keyMatch = key.match(followsKeyPattern)
        if (!keyMatch) {
            errors.push(`${where}: key must be <standard>@<exact semver>, like dimos-module@1.3.0`)
            continue
        }
        usedStandards.add(key)
        if (!standards[key]) {
            errors.push(`${where}: no entry for ${key} in standards`)
            continue
        }
        const standard = await loadStandard(standards[key], keyMatch[2], `standards.${key}`, context, errors, notes)
        if (standard) {
            for (const problem of checkAgainstSchema(standard.schema, details ?? {})) {
                errors.push(`${where}: ${problem}`)
            }
        }
        for (const [path, expression] of findEncodings(details, where)) {
            await compiler.compile(expression, path)
        }
    }
    for (const key of Object.keys(standards)) {
        if (!usedStandards.has(key)) {
            notes.push(`standards.${key}: not followed by anything`)
        }
    }
    return { errors, notes, table: compiler.compiledTable }
}

async function loadStandard(ref, expectedVersion, where, context, errors, notes) {
    let loaded
    try {
        loaded = await context.readRef(ref)
    } catch (error) {
        errors.push(`${where}: ${error.message}`)
        return null
    }
    if (loaded.bytes == null) {
        notes.push(`${where}: ${loaded.unchecked}; its schema was not checked`)
        return null
    }
    const standard = parseYaml(new TextDecoder().decode(loaded.bytes))
    const problems = checkAgainstSchema(standardSchema, standard)
    if (problems.length) {
        errors.push(...problems.map((problem) => `${where} (${loaded.where}): ${problem}`))
        return null
    }
    if (standard.version != expectedVersion) {
        errors.push(`${where}: file is version ${standard.version}, key says ${expectedVersion}`)
    }
    return standard
}

/** every !encoding value inside a follows entry's details, with where it is */
function findEncodings(value, path) {
    if (value == null || typeof value != "object") {
        return []
    }
    if (!Array.isArray(value) && encodingKey in value) {
        return [[path, value[encodingKey]]]
    }
    return Object.entries(value).flatMap(([key, item]) => findEncodings(item, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`))
}

function partsFromDetails(details, pointer) {
    let value = details
    for (const piece of pointer.split("/").slice(1)) {
        value = value?.[piece.replaceAll("~1", "/").replaceAll("~0", "~")]
    }
    if (!Array.isArray(value)) {
        throw new Error(`parts.from_details ${pointer} is not a list in the details`)
    }
    return value.map((item) => (typeof item == "string" ? item : Object.keys(item)[0]))
}

function makeCompiler({ table, context, errors, notes }) {
    const compiledTable = new Map()
    const inProgress = new Set()
    const encodingFiles = new Map()

    async function compileTableEntry(name, path = `encodings.${name}`) {
        if (compiledTable.has(name)) {
            return compiledTable.get(name)
        }
        if (inProgress.has(name)) {
            errors.push(`${path}: ${name} refers back to itself`)
            return null
        }
        inProgress.add(name)
        const result = await compile(table[name], `encodings.${name}`)
        inProgress.delete(name)
        compiledTable.set(name, result)
        return result
    }

    async function loadEncodingFile(ref, path) {
        const loaded = await context.readRef(ref)
        if (loaded.bytes == null) {
            notes.push(`${path}: ${loaded.unchecked}`)
            return null
        }
        const hash = ref.sha256
        if (encodingFiles.has(hash)) {
            return encodingFiles.get(hash)
        }
        const file = parseYaml(new TextDecoder().decode(loaded.bytes))
        const problems = checkAgainstSchema(encodingSchema, file)
        if (problems.length) {
            errors.push(...problems.map((problem) => `${path} (${loaded.where}): ${problem}`))
            encodingFiles.set(hash, null)
            return null
        }
        if (file.reads != null && !builtins.has(file.reads)) {
            errors.push(`${path} (${loaded.where}): reads "${file.reads}" is not a built-in encoding`)
        }
        let definition = null
        if (file.format != null) {
            definition = await loadFileDefinition(file, loaded.baseDir, `${path} (${loaded.where})`)
        }
        const result = { file, where: loaded.where, definition }
        encodingFiles.set(hash, result)
        return result
    }

    // an encoding file's definition: inline text/object, or a {url|path, sha256} relative to that file
    async function loadFileDefinition(file, fileDir, path) {
        const format = builtins.get(file.format)
        const fileContext = { ...context, readRef: (ref) => readRef(ref, { baseDir: fileDir, offline: context.offline }) }
        let details
        if (isRef(file.definition)) {
            details = file.definition
        } else if (file.format == "json-schema") {
            details = { schema: typeof file.definition == "string" ? parseYaml(file.definition) : file.definition }
        } else {
            const bytes = new TextEncoder().encode(String(file.definition))
            const inlineRef = { path: "(inline definition)", sha256: await sha256Hex(bytes) }
            details = { ...inlineRef, ...(file.type ? { type: file.type } : {}) }
            fileContext.readRef = async (ref) => (ref.path == inlineRef.path ? { bytes, baseDir: fileDir, where: path } : readRef(ref, { baseDir: fileDir, offline: context.offline }))
        }
        try {
            const definition = await format.load(details, fileContext)
            if (definition.unchecked) {
                notes.push(`${path}: ${definition.unchecked}`)
            }
            return { module: format, definition }
        } catch (error) {
            errors.push(`${path}: bad ${file.format} definition: ${error.message}`)
            return null
        }
    }

    /** follows `{use: Name}` table entries (no details) to what they name */
    function chaseName(name, seen = new Set()) {
        if (builtins.has(name) || seen.has(name)) {
            return name
        }
        const entry = table[name]
        if (entry && typeof entry == "object" && !Array.isArray(entry) && Object.keys(entry).length == 1 && "use" in entry) {
            seen.add(name)
            return typeof entry.use == "string" ? chaseName(entry.use, seen) : entry.use
        }
        return name
    }

    /**
     * @returns {Promise<{node: any, parts: string[]|null}|null>}
     */
    async function compile(expression, path) {
        if (typeof expression == "string") {
            if (builtins.has(expression)) {
                const module = builtins.get(expression)
                if (module.type != "label") {
                    errors.push(`${path}: ${expression} needs details: {use: ${expression}, ...}`)
                    return null
                }
                return { node: { kind: "builtin", module, definition: {}, path }, parts: null }
            }
            if (!(expression in table)) {
                errors.push(`${path}: no encoding named "${expression}"`)
                return null
            }
            const entry = await compileTableEntry(expression, path)
            return entry && { node: { kind: "name", name: expression, compiled: entry }, parts: entry.parts }
        }
        if (Array.isArray(expression)) {
            return compileList(expression, path)
        }
        if (expression == null || typeof expression != "object") {
            errors.push(`${path}: an encoding is a name, {use: ...}, {at: ..., encodings: ...} or a list, got ${JSON.stringify(expression)}`)
            return null
        }
        if ("at" in expression) {
            errors.push(`${path}: {at: ...} only works inside a list, after an entry that has parts`)
            return null
        }
        if (!("use" in expression)) {
            errors.push(`${path}: an encoding object needs use: (or at:)`)
            return null
        }
        return compileUse(expression, path)
    }

    async function compileUse(expression, path) {
        const { use, ...details } = expression
        const hasDetails = Object.keys(details).length > 0
        let target = use
        if (typeof use == "string" && !builtins.has(use)) {
            if (!(use in table)) {
                errors.push(`${path}: no encoding named "${use}"`)
                return null
            }
            if (!hasDetails) {
                return compile(use, path)
            }
            target = chaseName(use)
            if (typeof target == "string" && !builtins.has(target)) {
                errors.push(`${path}: ${use} takes no details (only a built-in schema language or a template does)`)
                return null
            }
        }
        if (typeof target == "string") {
            const module = builtins.get(target)
            if (module.type == "label") {
                if (hasDetails) {
                    errors.push(`${path}: ${target} takes no details`)
                    return null
                }
                return { node: { kind: "builtin", module, definition: {}, path }, parts: null }
            }
            const problems = checkAgainstSchema(module.detailsSchema, details)
            if (problems.length) {
                errors.push(...problems.map((problem) => `${path}: ${target} details: ${problem}`))
                return null
            }
            try {
                const definition = await module.load(details, context)
                if (definition.unchecked) {
                    notes.push(`${path}: ${definition.unchecked}`)
                }
                return { node: { kind: "builtin", module, definition, path }, parts: definition.unchecked ? null : module.parts(definition) }
            } catch (error) {
                errors.push(`${path}: bad ${target} definition: ${error.message}`)
                return null
            }
        }
        if (!isRef(target)) {
            errors.push(`${path}: use: must be a name or {url|path, sha256}`)
            return null
        }
        let loaded
        try {
            loaded = await loadEncodingFile(target, path)
        } catch (error) {
            errors.push(`${path}: ${error.message}`)
            return null
        }
        if (!loaded) {
            return null
        }
        const { file } = loaded
        if (file.kind != "template") {
            if (hasDetails) {
                errors.push(`${path}: ${loaded.where} is ${file.kind}, so it takes no details`)
                return null
            }
            return { node: { kind: "file", loaded, path }, parts: loaded.definition ? loaded.definition.module.parts(loaded.definition.definition) : null }
        }
        if (!hasDetails) {
            // a table entry naming a template file; its details come where it is used
            return { node: { kind: "file", loaded, path, details: null }, parts: null }
        }
        const problems = checkAgainstSchema(file.details_schema, details)
        if (problems.length) {
            errors.push(...problems.map((problem) => `${path}: details for ${loaded.where}: ${problem}`))
            return null
        }
        let parts = null
        try {
            parts = file.parts?.names ?? (file.parts?.from_details != null ? partsFromDetails(details, file.parts.from_details) : null)
        } catch (error) {
            errors.push(`${path}: ${error.message}`)
        }
        return { node: { kind: "file", loaded, path, details }, parts }
    }

    async function compileList(list, path) {
        const items = []
        let parts = null
        let anyPartsKnown = false
        for (const [index, item] of list.entries()) {
            const itemPath = `${path}[${index}]`
            if (item && typeof item == "object" && !Array.isArray(item) && "at" in item) {
                const { at, encodings, ...rest } = item
                if (Object.keys(rest).length) {
                    errors.push(`${itemPath}: {at, encodings} takes nothing else, got ${Object.keys(rest).join(", ")}`)
                }
                if (!Array.isArray(at) || at.length == 0 || !at.every((piece) => typeof piece == "string")) {
                    errors.push(`${itemPath}: at: must be a non-empty list of strings`)
                    continue
                }
                if (items.length == 0) {
                    errors.push(`${itemPath}: at: needs an earlier entry in the list for it to point into`)
                    continue
                }
                if (parts != null && !parts.includes(at[0])) {
                    errors.push(`${itemPath}: "${at[0]}" is not a part of the entries before it (parts: ${parts.join(", ")})`)
                } else if (!anyPartsKnown) {
                    notes.push(`${itemPath}: the entries before it name no parts, so "${at[0]}" was not checked`)
                }
                const inner = await compile(encodings, `${itemPath}.encodings`)
                items.push({ kind: "at", address: at, node: inner?.node ?? null, path: itemPath })
                continue
            }
            const compiled = await compile(item, itemPath)
            items.push(compiled?.node ?? null)
            if (compiled?.parts) {
                parts = [...new Set([...(parts ?? []), ...compiled.parts])]
                anyPartsKnown = true
            }
        }
        return { node: { kind: "list", items, path }, parts }
    }

    return { compile, compileTableEntry, compiledTable }
}
