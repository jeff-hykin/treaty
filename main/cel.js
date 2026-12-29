// !cel values: computed from other values of the program file; a value is computed when first read, and a loop is an error.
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

/** a value as CEL sees it: integers are CEL ints, and reading a !cel value computes it first */
function celView(value, compute) {
    if (value instanceof CelExpression) {
        return celView(compute(value), compute)
    }
    if (typeof value == "number" && Number.isInteger(value)) {
        return BigInt(value)
    }
    if (value && typeof value == "object") {
        return new Proxy(value, { get: (target, key) => (typeof key == "string" ? celView(target[key], compute) : target[key]) })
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

/** where a value sits, so computing it can write the result back */
function findExpressions(doc) {
    const found = new Map()
    const visit = (value, path, parent) => {
        if (value instanceof CelExpression) {
            found.set(value, { path, parent, key: path.at(-1), where: path.join(".") || "(root)" })
            return
        }
        if (value && typeof value == "object") {
            for (const [key, item] of Object.entries(value)) {
                visit(item, [...path, key], value)
            }
        }
    }
    visit(doc, [], null)
    return found
}

/**
 * Computes every !cel value of a program file in place. `doc` is the file with follows as a map by its keys
 * (`doc.follows["dimos-module@2.0.0"]`); `self` is the object or list the value sits in. A value that reads itself
 * while being computed (directly or through others) is an error naming the loop.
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
    const expressions = findExpressions(doc)

    const computing = []
    const failed = new Set()
    const reported = new Set()
    const report = (record, message) => {
        reported.add(record)
        errors.push(`${record.where}: ${message}`)
    }
    // a loop found while computing; reported once, at the value it starts and ends at
    class Loop extends Error {
        constructor(start, message) {
            super(message)
            this.start = start
        }
    }
    // a read of a value that already has an error
    class FailedRead extends Error {
        constructor(record) {
            super(`it reads ${record.where}, which has an error`)
            this.record = record
        }
    }
    const ours = (error) => [error, error?.cause].find((each) => each instanceof Loop || each instanceof FailedRead)
    const compute = (expression) => {
        const record = expressions.get(expression)
        if (computing.includes(record)) {
            const loop = [...computing.slice(computing.indexOf(record)), record].map((each) => each.where)
            throw new Loop(record, `!cel values can't depend on themselves: ${loop.join(" -> ")}`)
        }
        if (failed.has(record)) {
            throw new FailedRead(record)
        }
        computing.push(record)
        try {
            const result = fromCel(environment.parse(expression.source)({ doc: celView(doc, compute), self: celView(record.parent, compute) }), record.where)
            record.parent[record.key] = result
            if (record.path.length == 2 && record.path[0] == "follows") {
                followsEntries[record.key][record.key] = result
            }
            return result
        } catch (error) {
            failed.add(record)
            const known = ours(error)
            if (known instanceof Loop && known.start == record) {
                report(record, known.message)
                throw new FailedRead(record)
            }
            if (known instanceof Loop) {
                reported.add(record) // named in the loop's message
                throw known
            }
            if (known) {
                report(record, known.message)
                throw new FailedRead(record)
            }
            report(record, error.message.split("\n")[0])
            throw new FailedRead(record)
        } finally {
            computing.pop()
        }
    }
    for (const [expression, record] of expressions) {
        try {
            if (record.parent[record.key] === expression && !failed.has(record)) {
                compute(expression)
            }
        } catch (error) {
            if (!reported.has(record)) {
                report(record, ours(error)?.message ?? error.message)
            }
        }
    }
    for (const key of Object.keys(program ?? {})) {
        if (key != "follows") {
            program[key] = doc[key]
        }
    }
    return errors
}
