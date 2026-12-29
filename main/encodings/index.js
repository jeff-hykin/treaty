// every built-in encoding, by name
import labels from "./labels.js"
import jsonSchema from "./json_schema.js"
import cddl from "./cddl.js"
import lcm from "./lcm.js"
import protobuf from "./protobuf.js"
import kaitai from "./kaitai.js"
import idl from "./idl.js"

export const builtins = new Map([...labels, jsonSchema, cddl, lcm, protobuf, kaitai, ...idl].map((encoding) => [encoding.name, encoding]))
