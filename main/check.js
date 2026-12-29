// Checks a program file and compiles its encodings into nodes that main/data.js can run data through.
import { dirname, resolve } from "jsr:@std/path@1"
import { builtins } from "./encodings/index.js"
import { encodingKey, isRef, parseYaml, readRef, sha256Hex } from "./refs.js"
import { checkAgainstSchema, semverPattern } from "./schemas.js"

const repoRoot = resolve(dirname(new URL(import.meta.url).pathname), "..")
const standardSchema = JSON.parse(await Deno.readTextFile(`${repoRoot}/standards/standard.schema.json`))
const encodingSchema = JSON.parse(await Deno.readTextFile(`${repoRoot}/encodings/encoding.schema.json`))

const refSchema = {
    type: "object",
    required: ["sha256"],
    oneOf: [{ required: ["url"] }, { required: ["path"] }],
    additionalProperties: false,
    properties: { url: { type: "string" }, path: { type: "string" }, sha256: { type: "string" } },
}

const librarySchema = {
    type: "object",
    required: ["encodings"],
    additionalProperties: false,
    properties: {
        version: { type: "string", pattern: semverPattern.source },
        documentation: { type: "string" },
        encodings: { type: "object" },
        imports: { type: "object", additionalProperties: refSchema },
    },
}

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
        imports: { type: "object", additionalProperties: refSchema },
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

    const libraries = new Map()
    const compiler = makeCompiler({ table: program.encodings ?? {}, imports: program.imports ?? {}, context, errors, notes, libraries, where: "encodings" })
    for (const name of Object.keys(program.encodings ?? {})) {
        if (builtins.has(name) || name.includes(".")) {
            errors.push(`encodings.${name}: "${name}" is ${name.includes(".") ? "dotted (dots reach into imports)" : "a built-in encoding name"}`)
            continue
        }
        await compiler.compileTableEntry(name)
    }

    const standards = program.standards ?? {}
    const usedStandards = new Set()
    const followed = []
    for (const [index, entry] of program.follows.entries()) {
        const [key, details] = Object.entries(entry)[0]
        const where = `follows[${index}].${key}`
        const keyMatch = key.match(followsKeyPattern)
        if (!keyMatch) {
            errors.push(`${where}: key must be <standard>@<exact semver>, like dimos-module@1.3.0`)
            continue
        }
        usedStandards.add(key)
        let standard = null
        if (!standards[key]) {
            errors.push(`${where}: no entry for ${key} in standards`)
        } else {
            standard = await loadStandard(standards[key], keyMatch[2], `standards.${key}`, context, errors, notes)
        }
        if (standard) {
            for (const problem of checkAgainstSchema(standard.schema, details ?? {})) {
                errors.push(`${where}: ${problem}`)
            }
        }
        followed.push({ name: keyMatch[1], version: keyMatch[2], details: details ?? {}, standard, where })
        for (const [path, expression] of findEncodings(details, where)) {
            await compiler.compile(expression, path)
        }
    }
    checkRequiresAndLinks(followed, errors)
    for (const key of Object.keys(standards)) {
        if (!usedStandards.has(key)) {
            notes.push(`standards.${key}: not followed by anything`)
        }
    }
    return { errors, notes, table: compiler.compiledTable, compileName: (name) => compiler.compile(name, name) }
}

/** does a followed standard match "name@1" (a major), "name@1.2" or "name@1.2.3" */
function matchesVersionedName(entry, wanted) {
    const at = wanted.lastIndexOf("@")
    const name = wanted.slice(0, at)
    const version = wanted.slice(at + 1)
    return entry.name == name && (entry.version == version || entry.version.startsWith(`${version}.`))
}

/** the values a JSON pointer reaches; a "*" piece reaches every value, "@keys" every key */
function valuesAt(value, pointer) {
    let values = [value]
    for (const rawPiece of pointer.split("/").slice(1)) {
        const piece = rawPiece.replaceAll("~1", "/").replaceAll("~0", "~")
        values = values.flatMap((item) => {
            if (item == null || typeof item != "object") {
                return []
            }
            if (piece == "*") {
                return Object.values(item)
            }
            if (piece == "@keys") {
                return Object.keys(item)
            }
            return piece in item ? [item[piece]] : []
        })
    }
    return values
}

/** a standard's requires: (other standards the program must follow too) and links: (values naming another entry) */
function checkRequiresAndLinks(followed, errors) {
    for (const entry of followed) {
        for (const wanted of entry.standard?.requires ?? []) {
            if (!followed.some((other) => matchesVersionedName(other, wanted))) {
                errors.push(`${entry.where}: ${entry.name} requires the program to follow ${wanted} too`)
            }
        }
        for (const pointer of entry.standard?.unique ?? []) {
            const mine = valuesAt(entry.details, pointer)
            const clash = followed.find((other) => other != entry && other.name == entry.name && other.version == entry.version && valuesAt(other.details, pointer).some((value) => mine.includes(value)))
            if (clash && followed.indexOf(clash) < followed.indexOf(entry)) {
                errors.push(`${entry.where}: ${pointer} ${JSON.stringify(mine)} is already used by ${clash.where}`)
            }
        }
        for (const link of entry.standard?.links ?? []) {
            const targets = followed.filter((other) => matchesVersionedName(other, link.to))
            const keys = new Set(targets.flatMap((target) => valuesAt(target.details, link.key)))
            for (const value of valuesAt(entry.details, link.from)) {
                if (!keys.has(value)) {
                    errors.push(`${entry.where}: ${link.from} is ${JSON.stringify(value)}, but no ${link.to} entry has that ${link.key}`)
                }
            }
        }
    }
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

function makeCompiler({ table, imports, context, errors, notes, libraries, where }) {
    const compiledTable = new Map()

    /** the compiler of an imported encodings file, by its alias in imports: */
    async function library(alias, path) {
        const ref = imports[alias]
        if (!ref) {
            errors.push(`${path}: no import named "${alias}"`)
            return null
        }
        if (libraries.has(ref.sha256)) {
            return libraries.get(ref.sha256)
        }
        libraries.set(ref.sha256, null)
        let loaded
        try {
            loaded = await context.readRef(ref)
        } catch (error) {
            errors.push(`${path}: import ${alias}: ${error.message}`)
            return null
        }
        if (loaded.bytes == null) {
            notes.push(`${path}: import ${alias}: ${loaded.unchecked}`)
            return null
        }
        const file = parseYaml(new TextDecoder().decode(loaded.bytes))
        const problems = checkAgainstSchema(librarySchema, file)
        if (problems.length) {
            errors.push(...problems.map((problem) => `${path}: import ${alias} (${loaded.where}): ${problem}`))
            return null
        }
        const libraryContext = { ...context, baseDir: loaded.baseDir, readRef: (innerRef) => readRef(innerRef, { baseDir: loaded.baseDir, offline: context.offline }) }
        const libraryCompiler = makeCompiler({ table: file.encodings, imports: file.imports ?? {}, context: libraryContext, errors, notes, libraries, where: `${alias}(${loaded.where})` })
        libraries.set(ref.sha256, libraryCompiler)
        return libraryCompiler
    }

    function splitDotted(name) {
        const dot = name.indexOf(".")
        return dot == -1 ? null : [name.slice(0, dot), name.slice(dot + 1)]
    }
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
        const result = await compile(table[name], `${where}.${name}`)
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
            const dotted = splitDotted(expression)
            if (dotted) {
                const libraryCompiler = await library(dotted[0], path)
                return libraryCompiler && libraryCompiler.compile(dotted[1], path)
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
        if ("one_of" in expression) {
            return compileOneOf(expression, path)
        }
        if (!("use" in expression)) {
            errors.push(`${path}: an encoding object needs use: (or at:)`)
            return null
        }
        return compileUse(expression, path)
    }

    /** innerScope: the compiler whose names the !encoding values inside the details use (the one they were written in) */
    async function compileUse(expression, path, innerScope = null) {
        const { use, ...details } = expression
        const hasDetails = Object.keys(details).length > 0
        let target = use
        const dotted = typeof use == "string" ? splitDotted(use) : null
        if (dotted) {
            const libraryCompiler = await library(dotted[0], path)
            return libraryCompiler && libraryCompiler.compileUse({ ...details, use: dotted[1] }, path, innerScope ?? self)
        }
        if (typeof use == "string" && !builtins.has(use)) {
            if (!(use in table)) {
                errors.push(`${path}: no encoding named "${use}"`)
                return null
            }
            if (!hasDetails) {
                return compile(use, path)
            }
            target = chaseName(use)
            const chasedDotted = typeof target == "string" ? splitDotted(target) : null
            if (chasedDotted) {
                const libraryCompiler = await library(chasedDotted[0], path)
                return libraryCompiler && libraryCompiler.compileUse({ ...details, use: chasedDotted[1] }, path, innerScope ?? self)
            }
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
        // encodings written inside the details (a module-ref's protocols) are checked too
        for (const [innerPath, innerExpression] of findEncodings(details, `${path}.details`)) {
            await (innerScope ?? self).compile(innerExpression, innerPath)
        }
        let parts = null
        try {
            parts = file.parts?.names ?? (file.parts?.from_details != null ? partsFromDetails(details, file.parts.from_details) : null)
        } catch (error) {
            errors.push(`${path}: ${error.message}`)
        }
        return { node: { kind: "file", loaded, path, details }, parts, locate: file.parts?.locate ?? null }
    }

    // data conforms when any one of the choices accepts it (a PoseStamped or null)
    async function compileOneOf(expression, path) {
        const { one_of: choices, ...rest } = expression
        if (Object.keys(rest).length || !Array.isArray(choices) || choices.length < 2) {
            errors.push(`${path}: {one_of: [...]} takes a list of two or more encodings and nothing else`)
            return null
        }
        const compiled = []
        for (const [index, choice] of choices.entries()) {
            compiled.push(await compile(choice, `${path}.one_of[${index}]`))
        }
        return { node: { kind: "one_of", choices: compiled.map((choice) => choice?.node ?? null), path }, parts: null }
    }

    async function compileList(list, path) {
        const items = []
        let parts = null
        let anyPartsKnown = false
        const locate = {}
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
                // a template's "*" locate is every part's location, with "*" standing for the part's name
                const pattern = locate[at[0]] ?? (locate["*"] ? locate["*"].map((piece) => (piece == "*" ? at[0] : piece)) : null)
                const located = pattern ? [...pattern, ...at.slice(1)] : null
                items.push({ kind: "at", address: at, located, node: inner?.node ?? null, path: itemPath })
                continue
            }
            const compiled = await compile(item, itemPath)
            items.push(compiled?.node ?? null)
            if (compiled?.parts) {
                parts = [...new Set([...(parts ?? []), ...compiled.parts])]
                anyPartsKnown = true
            }
            Object.assign(locate, compiled?.locate ?? {})
        }
        return { node: { kind: "list", items, path }, parts }
    }

    const self = { compile, compileUse, compileTableEntry, compiledTable }
    return self
}
