// A program file as plain JSON: YAML parsed, every !cel value computed (!encoding values stay {"!encoding": ...}).
import { resolveCel } from "./cel.js"
import { parseYaml } from "./refs.js"

/**
 * @param {string} text a program file's YAML
 * @returns {{value: any, errors: string[]}} value is JSON-safe once errors is empty
 */
export function resolveYaml(text) {
    const value = parseYaml(text)
    const errors = resolveCel(value)
    return { value: JSON.parse(JSON.stringify(value)), errors }
}
