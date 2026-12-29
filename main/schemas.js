import Ajv2020 from "https://esm.sh/ajv@8.17.1/dist/2020"
import addFormats from "https://esm.sh/ajv-formats@3.0.1"

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
const compiled = new Map()

/** @returns {string[]} problems, empty when the value satisfies the schema */
export function checkAgainstSchema(schema, value) {
    let validate = compiled.get(schema)
    if (!validate) {
        validate = ajv.compile(schema)
        compiled.set(schema, validate)
    }
    if (validate(value)) {
        return []
    }
    return validate.errors.map((error) => `${error.instancePath || "(top)"} ${error.message}${error.params ? " " + JSON.stringify(error.params) : ""}`)
}

/** throws when the schema itself is not valid JSON Schema */
export function compileSchema(schema) {
    ajv.compile(schema)
}

export const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/

export const fileRefSchema = {
    type: "object",
    required: ["sha256"],
    oneOf: [{ required: ["url"] }, { required: ["path"] }],
    additionalProperties: false,
    properties: {
        url: { type: "string" },
        path: { type: "string" },
        sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    },
}

export const typedFileRefSchema = {
    ...fileRefSchema,
    required: ["sha256", "type"],
    properties: { ...fileRefSchema.properties, type: { type: "string" } },
}
