// !cel values: computed from other values of the program file, in dependency order (a cycle is an error).
import { Environment } from "npm:@marcbachmann/cel-js@8.0.1"

/** a !cel value before it is computed */
export class CelExpression {
    constructor(source) {
        this.source = source
    }
}

const environment = new Environment({ homogeneousAggregateLiterals: false })
    .registerVariable("doc", "dyn")
    .registerVariable("self", "dyn")

const chainOps = new Set([".", ".?", "[]", "[?]"])

/** the paths an expression reads: {root: "doc"|"self", keys: [...]}, each cut at its first key that isn't a literal */
function readPaths(node, out = []) {
    if (Array.isArray(node)) {
        node.forEach((item) => readPaths(item, out))
        return out
    }
    if (node == null || typeof node != "object") {
        return out
    }
    if (node.op == "id") {
        if (node.args == "doc" || node.args == "self") {
            out.push({ root: node.args, keys: [] })
        }
        return out
    }
    if (!chainOps.has(node.op)) {
        readPaths(node.args, out)
        return out
    }
    const links = []
    let base = node
    while (base?.op && chainOps.has(base.op)) {
        links.unshift(base)
        base = base.args[0]
    }
    if (base?.op != "id" || (base.args != "doc" && base.args != "self")) {
        readPaths(base, out)
        links.forEach((link) => link.op.startsWith("[") && readPaths(link.args[1], out))
        return out
    }
    const keys = []
    let dynamic = false
    for (const link of links) {
        const key = link.op.startsWith(".") ? link.args[1] : link.args[1]?.op == "value" ? link.args[1].args : null
        if (link.op.startsWith("[")) {
            readPaths(link.args[1], out)
        }
        if (key == null || dynamic) {
            dynamic = true
            continue
        }
        keys.push(String(key))
    }
    out.push({ root: base.args, keys })
    return out
}

/** YAML values as CEL sees them: integers are CEL ints */
function toCel(value) {
    if (typeof value == "number" && Number.isInteger(value)) {
        return BigInt(value)
    }
    if (Array.isArray(value)) {
        return value.map(toCel)
    }
    if (value && typeof value == "object" && !(value instanceof CelExpression)) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toCel(item)]))
    }
    return value
}

/** CEL results back as YAML values */
function fromCel(value, where) {
    if (typeof value == "bigint") {
        if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
            throw new Error(`${where}: ${value} doesn't fit a JSON number`)
        }
        return Number(value)
    }
    if (Array.isArray(value)) {
        return value.map((item) => fromCel(item, where))
    }
    if (value instanceof Map) {
        return Object.fromEntries([...value].map(([key, item]) => [String(key), fromCel(item, where)]))
    }
    if (value && typeof value == "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromCel(item, where)]))
    }
    return value
}

const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((key, index) => path[index] == key)

/**
 * Computes every !cel value of a program file in place. `doc` is the file with follows as a map by its keys
 * (`doc.follows["dimos-module@2.0.0"]`); `self` is the object or list the value sits in.
 * @returns {string[]} errors
 */
export function resolveCel(program) {
    const errors = []
    const follows = {}
    const followsEntries = {}
    for (const entry of Array.isArray(program?.follows) ? program.follows : []) {
        for (const [key, details] of Object.entries(entry ?? {})) {
            if (!(key in follows)) {
                follows[key] = details
                followsEntries[key] = entry
            }
        }
    }
    const doc = { ...program, follows }

    const expressions = []
    const visit = (value, path, parent) => {
        if (value instanceof CelExpression) {
            expressions.push({ source: value.source, path, parentPath: path.slice(0, -1), where: path.join(".") || "(root)" })
            return
        }
        if (value && typeof value == "object") {
            for (const [key, item] of Object.entries(value)) {
                visit(item, [...path, key], value)
            }
        }
    }
    visit(doc, [], null)
    if (expressions.length == 0) {
        return errors
    }

    for (const expression of expressions) {
        try {
            expression.parsed = environment.parse(expression.source)
            expression.reads = readPaths(expression.parsed.ast).map(({ root, keys }) => (root == "doc" ? keys : [...expression.parentPath, ...keys]))
        } catch (error) {
            errors.push(`${expression.where}: ${error.message.split("\n")[0]}`)
            expression.reads = []
        }
    }
    for (const expression of expressions) {
        expression.dependsOn = expressions.filter((other) => expression.reads.some((read) => startsWith(other.path, read) || startsWith(read, other.path)))
    }

    const order = []
    const state = new Map()
    const reportedCycles = new Set()
    const place = (expression, stack) => {
        if (state.get(expression) == "done") {
            return
        }
        if (state.get(expression) == "visiting") {
            const cycle = [...stack.slice(stack.indexOf(expression)), expression].map((each) => each.where)
            const name = [...cycle.slice(0, -1)].sort().join("|")
            if (!reportedCycles.has(name)) {
                reportedCycles.add(name)
                errors.push(`${expression.where}: !cel values can't depend on themselves: ${cycle.join(" -> ")}`)
            }
            return
        }
        state.set(expression, "visiting")
        for (const dependency of expression.dependsOn) {
            place(dependency, [...stack, expression])
        }
        state.set(expression, "done")
        order.push(expression)
    }
    expressions.forEach((expression) => place(expression, []))
    if (errors.length) {
        return errors
    }

    const celDoc = toCel(doc)
    const at = (root, path) => path.reduce((value, key) => value?.[key], root)
    for (const expression of order) {
        let result
        try {
            result = expression.parsed({ doc: celDoc, self: at(celDoc, expression.parentPath) })
            result = fromCel(result, expression.where)
        } catch (error) {
            errors.push(`${expression.where}: ${error.message.split("\n")[0]}`)
            continue
        }
        const key = expression.path.at(-1)
        at(celDoc, expression.parentPath)[key] = toCel(result)
        at(doc, expression.parentPath)[key] = result
        if (expression.path.length == 2 && expression.path[0] == "follows") {
            followsEntries[key][key] = result
        }
    }
    for (const key of Object.keys(program ?? {})) {
        if (key != "follows") {
            program[key] = doc[key]
        }
    }
    return errors
}
