import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1"
import { dirname, fromFileUrl, join } from "jsr:@std/path@1"
import { decode as decodeCbor, encode as encodeCbor } from "https://esm.sh/cbor-x@1.6.0"
import { gzipSync, zipSync } from "https://esm.sh/fflate@0.8.2"
import { compress as compressLz4 } from "https://esm.sh/lz4js@0.2.0"
import { checkProgram } from "./check.js"
import { resolveYaml } from "./resolve.js"
import { decodeWith } from "./data.js"
import { builtins } from "./encodings/index.js"
import { sha256Hex } from "./refs.js"

const repoRoot = join(dirname(fromFileUrl(import.meta.url)), "..")
const example = join(repoRoot, "examples/modules/box-filter/program.yaml")
const exampleText = await Deno.readTextFile(example)

/** writes the example with `edit` applied, next to the original so its relative paths still work */
async function checkEdited(edit) {
    const path = join(repoRoot, "examples/modules/box-filter", `.test-${crypto.randomUUID()}.yaml`)
    await Deno.writeTextFile(path, edit(exampleText))
    try {
        return await checkProgram(path, { offline: true })
    } finally {
        await Deno.remove(path)
    }
}

function replaceOnce(text, from, to) {
    assert(text.includes(from), `example no longer contains ${from}`)
    return text.replace(from, to)
}

Deno.test("the example passes, fetching its urls", async () => {
    const { errors } = await checkProgram(example)
    assertEquals(errors, [])
})

Deno.test("a wrong hash fails", async () => {
    const { errors } = await checkEdited((text) => text.replace(/(encodings\/index\.yaml, sha256: )[0-9a-f]/, "$1x"))
    assertMatch(errors.join("\n"), /sha256 must be 64 lowercase hex/)
    const second = await checkEdited((text) => text.replace(/(encodings\/index\.yaml, sha256: )([0-9a-f])/, (_, prefix, digit) => prefix + (digit == "0" ? "1" : "0")))
    assertMatch(second.errors.join("\n"), /hash mismatch/)
})

Deno.test("at: must name a part of an earlier entry", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "- at: [frame_id]", "- at: [frame]"))
    assertMatch(errors.join("\n"), /"frame" is not a part/)
})

Deno.test("at: must be a list of strings", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "- at: [frame_id]", "- at: frame_id"))
    assertMatch(errors.join("\n"), /at: must be a non-empty list of strings/)
})

Deno.test("a template's details are checked", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "params: [name]", "parameters: [name]"))
    assertMatch(errors.join("\n"), /details for .*dimos-rpc-call/)
})

Deno.test("a followed standard needs a standards entry with the same version", async () => {
    const missing = await checkEdited((text) => replaceOnce(text, "  dimos-module@2.0.0: {", "  dimos-module@2.1.0: {"))
    assertMatch(missing.errors.join("\n"), /no entry for dimos-module@2.0.0/)
    const mismatch = await checkEdited((text) => text.replaceAll("dimos-module@2.0.0", "dimos-module@2.1.0"))
    assertMatch(mismatch.errors.join("\n"), /file is version 2.0.0, key says 2.1.0/)
})

Deno.test("the standard's schema checks the details", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "      outputs:", "      outptus:"))
    assertMatch(errors.join("\n"), /must NOT have additional properties/)
})

Deno.test("names must resolve, may not loop, and may not reuse a built-in", async () => {
    const unknownImport = await checkEdited((text) => replaceOnce(text, "dimos.Bool", "dimoz.Bool"))
    assertMatch(unknownImport.errors.join("\n"), /no import named "dimoz"/)
    const unknown = await checkEdited((text) => replaceOnce(text, "cloud: !encoding msgs.sensor_msgs.PointCloud2", "cloud: !encoding PointCloud3"))
    assertMatch(unknown.errors.join("\n"), /no encoding named "PointCloud3"/)
    const loop = await checkEdited((text) => replaceOnce(text, "encodings:\n", "encodings:\n  LoopA: LoopB\n  LoopB: LoopA\n"))
    assertMatch(loop.errors.join("\n"), /refers back to itself/)
    const builtin = await checkEdited((text) => replaceOnce(text, "encodings:\n", "encodings:\n  json: cbor\n"))
    assertMatch(builtin.errors.join("\n"), /"json" is a built-in encoding name/)
})

Deno.test("a bad inline definition fails", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "schema: { type: number,", "schema: { type: numbr,"))
    assertMatch(errors.join("\n"), /bad json-schema definition/)
})

Deno.test("data: lcm, json schema and at: run on real bytes", async () => {
    const { errors, table } = await checkProgram(example)
    assertEquals(errors, [])
    const data = (name) => Deno.readFile(join(repoRoot, "examples/modules/box-filter/data", name))
    const notes = []
    assertEquals(decodeWith(table.get("BoxSize").node, await data("box-size.lcm.bin"), notes), { x: 0.4, y: 0.4, z: 0.3 })
    let failure = null
    try {
        decodeWith(table.get("BoxSize").node, await data("box-size-zero-height.lcm.bin"), notes)
    } catch (error) {
        failure = error.message
    }
    assertMatch(failure, /at z.*must be > 0/)
})

function decodeBuiltin(name, input, definition = {}) {
    return builtins.get(name).decode(input, definition)
}

Deno.test("labels decode their format and refuse others", () => {
    const text = (string) => new TextEncoder().encode(string)
    assertEquals(decodeBuiltin("json", text('{"a": [1]}')), { a: [1] })
    assertEquals(decodeBuiltin("yaml", text("a: [1]")), { a: [1] })
    assertEquals(decodeBuiltin("toml", text("a = [1]")), { a: [1] })
    assertEquals(decodeBuiltin("xml", text("<a><b>1</b></a>")), { a: { b: 1 } })
    assertEquals(decodeBuiltin("cbor", encodeCbor({ a: 1 })), { a: 1 })
    assertEquals(decodeBuiltin("utf8", text("hé")), "hé")
    assertEquals(decodeBuiltin("utf16", new Uint8Array([104, 0, 105, 0])), "hi")
    assertEquals(decodeBuiltin("base64", text("aGk=")), text("hi"))
    assertEquals(decodeBuiltin("gzip", gzipSync(text("hi"))), text("hi"))
    assertEquals(decodeBuiltin("zip", zipSync({ "a.txt": text("hi") }))["a.txt"], text("hi"))
    assertEquals(decodeBuiltin("lz4", new Uint8Array(compressLz4(text("hi hi hi hi")))), text("hi hi hi hi"))
    for (const [name, bad] of [["json", "{"], ["xml", "<a>"], ["utf8", new Uint8Array([0xff])], ["base64", "a$"], ["gzip", "nope"]]) {
        let threw = false
        try {
            decodeBuiltin(name, typeof bad == "string" ? text(bad) : bad)
        } catch {
            threw = true
        }
        assert(threw, `${name} accepted bad data`)
    }
})

/** loads a schema language's definition from inline text, the way a referenced file would be */
async function loadFromText(name, text, extra = {}) {
    const bytes = new TextEncoder().encode(text)
    const ref = { path: "inline", sha256: await sha256Hex(bytes), ...extra }
    return builtins.get(name).load(ref, { readRef: async () => ({ bytes, baseDir: "." }) })
}

Deno.test("protobuf decodes a message", async () => {
    const definition = await loadFromText("protobuf", 'syntax = "proto3"; message Point { double x = 1; string name = 2; }', { type: "Point" })
    // field 1 (double) = 1.5, field 2 (string) = "a"
    const bytes = new Uint8Array([0x09, 0, 0, 0, 0, 0, 0, 0xf8, 0x3f, 0x12, 0x01, 0x61])
    assertEquals(decodeBuiltin("protobuf", bytes, definition), { x: 1.5, name: "a" })
    assertEquals(builtins.get("protobuf").parts(definition), ["x", "name"])
})

Deno.test("kaitai decodes with a compiled .ksy", async () => {
    const definition = await loadFromText("kaitai", "meta: { id: pair, endian: le }\nseq:\n  - { id: a, type: u2 }\n  - { id: b, type: u1 }\n")
    assertEquals(decodeBuiltin("kaitai", new Uint8Array([1, 2, 3]), definition), { a: 0x0201, b: 3 })
    let threw = false
    try {
        decodeBuiltin("kaitai", new Uint8Array([1]), definition)
    } catch {
        threw = true
    }
    assert(threw)
})

Deno.test("cddl checks values", async () => {
    const definition = await builtins.get("cddl").load({ rule: "[* int]" }, {})
    assertEquals(decodeBuiltin("cddl", [1, 2], definition), [1, 2])
    let threw = false
    try {
        decodeBuiltin("cddl", ["a"], definition)
    } catch {
        threw = true
    }
    assert(threw)
})

Deno.test("idl reads CDR and XCDR2, each refusing the other", async () => {
    const idl = "module m { struct P { float x; string name; }; };"
    const cdr = await loadFromText("idl-cdr", idl, { type: "m::P" })
    const xcdr2 = await loadFromText("idl-xcdr2", idl, { type: "m::P" })
    // header [0, kind, 0, 0], then float 1.5 LE, then string length 2 (incl NUL) "a\0"
    const body = [0, 0, 0xc0, 0x3f, 2, 0, 0, 0, 0x61, 0]
    const cdrBytes = new Uint8Array([0, 0x01, 0, 0, ...body])
    const xcdr2Bytes = new Uint8Array([0, 0x11, 0, 0, ...body])
    assertEquals(decodeBuiltin("idl-cdr", cdrBytes, cdr), { x: 1.5, name: "a" })
    assertEquals(decodeBuiltin("idl-xcdr2", xcdr2Bytes, xcdr2), { x: 1.5, name: "a" })
    assertEquals(builtins.get("idl-cdr").parts(cdr), ["x", "name"])
    for (const [name, definition, bytes] of [["idl-cdr", cdr, xcdr2Bytes], ["idl-xcdr2", xcdr2, cdrBytes], ["idl-cdr", cdr, new Uint8Array([0, 1, 0, 0, 1])]]) {
        let threw = false
        try {
            decodeBuiltin(name, bytes, definition)
        } catch {
            threw = true
        }
        assert(threw, `${name} accepted bad data`)
    }
})

Deno.test("data: a template's located part (MsgValue's lcm bytes) is checked", async () => {
    const { errors, table } = await checkProgram(example)
    assertEquals(errors, [])
    const { Tag } = await import("https://esm.sh/cbor-x@1.6.0")
    const lcmBytes = await Deno.readFile(join(repoRoot, "examples/modules/box-filter/data", "box-size-zero-height.lcm.bin"))
    // what the cbor layer before it hands on: the decoded tag
    const value = decodeCbor(encodeCbor(new Tag(["dimos.msgs.geometry_msgs.Vector3:Vector3", lcmBytes], 4047)))
    let failure = null
    try {
        decodeWith(table.get("BoxSizeValue").node, value, [])
    } catch (error) {
        failure = error.message
    }
    assertMatch(failure, /at lcm.*at z.*must be > 0/)
})

Deno.test("standards: requires and links", async () => {
    const tfHash = await sha256Hex(await Deno.readFile(join(repoRoot, "examples/dimos/standards/dimos-tf-module-1.0.0.yaml")))
    const { errors } = await checkEdited((text) => replaceOnce(text, "follows:\n", `follows:
  - dimos-tf-module@1.0.0:
      modules:
        NotAModule:
          edges: [[world, base_link]]
`).replace("standards:\n", `standards:
  dimos-tf-module@1.0.0: { path: ../../dimos/standards/dimos-tf-module-1.0.0.yaml, sha256: ${tfHash} }
`))
    assertMatch(errors.join("\n"), /\/modules\/@keys is "NotAModule", but no dimos-module@2 entry has that \/modules\/@keys/)
})

Deno.test("a standard is followed once", async () => {
    const { errors } = await checkEdited((text) => text.replace(/\nencodings:\n/, `
  - dimos-module@2.0.0:
      modules:
        Another:
          runs: { python: "a.b:Another" }

encodings:
`))
    assertMatch(errors.join("\n"), /dimos-module@2.0.0 is already followed above/)
})

Deno.test("one_of accepts any choice, and cddl takes a root and includes", async () => {
    const program = join(repoRoot, "examples/modules/box-filter", `.test-${crypto.randomUUID()}.yaml`)
    const rulesPath = join(repoRoot, "examples/modules/box-filter", `.test-${crypto.randomUUID()}.cddl`)
    const sharedPath = join(repoRoot, "examples/modules/box-filter", `.test-${crypto.randomUUID()}.cddl`)
    await Deno.writeTextFile(rulesPath, "first = int\npair = [name, name]\n")
    await Deno.writeTextFile(sharedPath, "name = tstr\n")
    const hashOf = async (path) => sha256Hex(await Deno.readFile(path))
    await Deno.writeTextFile(program, `name: t
version: 0.0.1
follows: []
encodings:
  Pair:
    use: cddl
    path: ${rulesPath.split("/").at(-1)}
    sha256: ${await hashOf(rulesPath)}
    root: pair
    includes: [{ path: ${sharedPath.split("/").at(-1)}, sha256: ${await hashOf(sharedPath)} }]
  PairOrNull:
    - cbor
    - one_of: [Pair, { use: cddl, rule: "null" }]
`)
    try {
        const { errors, table } = await checkProgram(program, { offline: true })
        assertEquals(errors, [])
        assertEquals(decodeWith(table.get("PairOrNull").node, encodeCbor(["a", "b"]), []), ["a", "b"])
        assertEquals(decodeWith(table.get("PairOrNull").node, encodeCbor(null), []), null)
        let threw = false
        try {
            decodeWith(table.get("PairOrNull").node, encodeCbor(["a", 1]), [])
        } catch {
            threw = true
        }
        assert(threw)
    } finally {
        await Promise.all([program, rulesPath, sharedPath].map((path) => Deno.remove(path)))
    }
})

Deno.test("media.Png is checked by Kaitai's png.ksy with its imports", async () => {
    const program = join(repoRoot, "examples/modules/box-filter", `.test-${crypto.randomUUID()}.yaml`)
    const index = join(repoRoot, "examples/media/index.yaml")
    await Deno.writeTextFile(program, `name: t
version: 0.0.1
follows: []
imports:
  media: { path: ../../media/index.yaml, sha256: ${await sha256Hex(await Deno.readFile(index))} }
`)
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0))
    try {
        const { errors, compileName } = await checkProgram(program)
        assertEquals(errors, [])
        const compiled = await compileName("media.Png")
        assertEquals(decodeWith(compiled.node, png, []).ihdr.width, 1)
        let threw = false
        try {
            decodeWith(compiled.node, png.slice(0, 30), [])
        } catch {
            threw = true
        }
        assert(threw)
    } finally {
        await Deno.remove(program)
    }
})

Deno.test("!cel: values reference other standards' values, in dependency order", () => {
    const { value, errors } = resolveYaml(`name: t
version: 0.1.0
follows:
  - a@1.0.0:
      url: !cel '"http://localhost:" + string(doc.follows["b@1.0.0"].port)'
  - b@1.0.0:
      base: 7000
      port: !cel self.base + 1
      ports: !cel "[self.port, self.port * 2]"
`)
    assertEquals(errors, [])
    assertEquals(value.follows[0]["a@1.0.0"].url, "http://localhost:7001")
    assertEquals(value.follows[1]["b@1.0.0"].ports, [7001, 14002])
})

Deno.test("!cel: a cycle is refused, naming its values", () => {
    assertEquals(resolveYaml(`x: !cel doc.y\ny: !cel doc.x + 1\n`).errors, ["x: !cel values can't depend on themselves: x -> y -> x"])
    assertMatch(resolveYaml(`z: !cel self\n`).errors.join("\n"), /z -> z/)
})

Deno.test("!cel: only reads that happen count, so a computed key reads just that key", () => {
    const { value, errors } = resolveYaml(`follows:
  - a@1.0.0:
      x: 1
      y: !cel '["b@1.0.0"].map(name, doc.follows[name].p)[0] + 1'
  - b@1.0.0:
      p: !cel '["a@1.0.0"].map(name, doc.follows[name].x)[0] + 10'
`)
    assertEquals(errors, [])
    assertEquals(value.follows[0]["a@1.0.0"].y, 12)
})

Deno.test("!cel: the standard's schema checks the computed value", async () => {
    const { errors } = await checkEdited((text) => replaceOnce(text, "runs: {", "description: !cel string(1 + 1)\n          runs: {"))
    assertEquals(errors, [])
    const bad = await checkEdited((text) => replaceOnce(text, "runs: {", "description: !cel 1 + 1\n          runs: {"))
    assertMatch(bad.errors.join("\n"), /description/)
})

Deno.test("!cel: a literal key reads only that key, so values may read each other's siblings", () => {
    const { value, errors } = resolveYaml(`follows:
  - a@1.0.0:
      x: 1
      y: !cel 'doc.follows["b@1.0.0"].p + 1'
  - b@1.0.0:
      p: !cel 'doc.follows["a@1.0.0"].x + 10'
      q: !cel 'self["p"] * 2'
`)
    assertEquals(errors, [])
    assertEquals(value.follows, [{ "a@1.0.0": { x: 1, y: 12 } }, { "b@1.0.0": { p: 11, q: 22 } }])
})
