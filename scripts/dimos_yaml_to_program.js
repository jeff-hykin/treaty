#!/usr/bin/env -S deno run --allow-all
// Converts a DimOS Desktop app's dimos.yaml (spec v1.5 - v1.11) into a Treaty program.yaml, one standard per concern.
// Usage: scripts/dimos_yaml_to_program.js <app checkout> <out dir>
// Comments travel with the values they sit on (a comment above a key goes above its value). Prints what it could not
// map; those keys need a person.
import { basename, join, relative, resolve } from "jsr:@std/path@1"
import { Document, isMap, isNode, parseDocument } from "https://esm.sh/yaml@2.6.1"

const [appDir, outDir] = Deno.args
const sourceDocument = parseDocument(await Deno.readTextFile(join(appDir, "dimos.yaml")))
const source = sourceDocument.toJS()

/** the YAML node at a path in dimos.yaml, with the comment above its key moved onto it (plain values stay plain) */
function node(...path) {
    const parent = path.length > 1 ? sourceDocument.getIn(path.slice(0, -1), true) : sourceDocument.contents
    const pair = isMap(parent) ? parent.items.find((item) => (item.key?.value ?? item.key) == path.at(-1)) : null
    const value = sourceDocument.getIn(path, true)
    if (!isNode(value)) {
        return value
    }
    const copy = value.clone()
    // a comment above a map's first key belongs to the map itself in the parsed document
    const keyComment = pair?.key?.commentBefore ?? (parent?.items?.[0] == pair ? parent?.commentBefore : null)
    if (keyComment) {
        copy.commentBefore = copy.commentBefore ? `${keyComment}\n${copy.commentBefore}` : keyComment
    }
    return copy
}

const specMinor = Number(String(source["spec-version"] ?? "v1.0").split(".")[1] ?? 0)
const hasFlake = await Deno.stat(join(appDir, "flake.nix")).then(() => true, () => false)
const flakeText = hasFlake ? await Deno.readTextFile(join(appDir, "flake.nix")) : ""
const unmapped = []
const follows = []

const desktopApp = { title: source.title }
desktopApp.icon = "icon.svg"
if (source.theme != null) {
    desktopApp.theme = source.theme
}
desktopApp.serves = hasFlake && flakeText.includes("dimos-app-server") ? { server: "dimos-app-server" } : "static"
if (source.dev) {
    desktopApp.dev = node("dev")
}
if (source.connects) {
    desktopApp.connects = node("connects")
}
if (source.frontend?.css) {
    desktopApp.css = node("frontend", "css")
}
const providers = {}
let zenohGateway = null
for (const [provider, value] of Object.entries(source.uses ?? {})) {
    if (provider == "@css") {
        desktopApp.css = node("uses", provider)
        continue
    }
    if (provider == "@zenoh-gateway") {
        zenohGateway = typeof value == "string" ? value : value?.version
        continue
    }
    const client = {}
    let endpoints = value
    if (typeof value == "string") {
        client.version = value
        endpoints = null
    } else if (value && !Array.isArray(value)) {
        if (value.version) {
            client.version = value.version
        }
        if (value.optional != null) {
            client.optional = value.optional
        }
        if (value.env) {
            desktopApp.env = node("uses", provider, "env")
        }
        endpoints = value.endpoints ? node("uses", provider, "endpoints") : null
        for (const key of Object.keys(value)) {
            if (!["version", "env", "endpoints", "optional"].includes(key)) {
                unmapped.push(`uses.${provider}.${key}`)
            }
        }
    }
    if (Array.isArray(value)) {
        endpoints = node("uses", provider)
    }
    if (endpoints && (endpoints.items ?? endpoints).length) {
        client.endpoints = endpoints
    }
    if (client.endpoints || client.version) {
        providers[provider] = client
    }
}
const provides = source.provides ? node("provides") : null
if (source.provides?.["x-private"]) {
    desktopApp.private = node("provides", "x-private")
    provides.delete("x-private")
}
follows.push({ "desktop-app@1.0.0": desktopApp })
if (Object.keys(providers).length) {
    follows.push({ "http-client@1.0.0": { providers } })
}
if (provides) {
    follows.push({ "http-api@1.0.0": provides })
}
// no zenoh section: from spec v1.2 the pages get nothing (so no entry); before it they got everything
if (source.zenoh || (zenohGateway && specMinor < 2)) {
    const acl = {}
    if (zenohGateway) {
        acl.gateway = zenohGateway
    }
    acl.default_permission = source.zenoh?.default_permission ?? (specMinor < 2 ? "allow" : "deny")
    for (const side of ["read", "write"]) {
        if (source.zenoh?.[side]) {
            acl[side] = node("zenoh", side)
        }
    }
    for (const key of Object.keys(source.zenoh ?? {})) {
        if (!["default_permission", "read", "write"].includes(key)) {
            unmapped.push(`zenoh.${key}`)
        }
    }
    follows.push({ "zenoh-acl@1.0.0": acl })
}
if (hasFlake) {
    const systems = ["aarch64-darwin", "x86_64-darwin", "x86_64-linux", "aarch64-linux"]
    const nix = { packages: Object.fromEntries(systems.map((system) => [system, `packages.${system}.dimosApp`])) }
    if (desktopApp.serves != "static") {
        nix.executables = { "dimos-app-server": "bin/dimos-app-server" }
    }
    if (source.caches) {
        nix.caches = node("caches")
    }
    if (source.nix?.cache) {
        nix.prebuilt = node("nix", "cache")
    }
    follows.push({ "nix-package@1.0.0": nix })
}
for (const key of Object.keys(source)) {
    if (!["title", "version", "spec-version", "theme", "uses", "zenoh", "provides", "caches", "nix", "dev", "connects", "frontend"].includes(key)) {
        unmapped.push(key)
    }
}

const standardsDir = resolve(join(new URL(".", import.meta.url).pathname, "../examples/dimos/standards"))
const used = [...new Set(follows.map((entry) => Object.keys(entry)[0]))]
const standards = Object.fromEntries(used.map((key) => {
    const [name, version] = key.split("@")
    return [key, { path: relative(resolve(outDir), join(standardsDir, `${name}-${version}.yaml`)), sha256: "TBD" }]
}))
const program = { name: basename(resolve(appDir)), version: String(source.version ?? "0.0.0"), follows, standards }
const header = `# ${source.title}: converted from dimos.yaml (spec ${source["spec-version"]}) by scripts/dimos_yaml_to_program.js\n\n`
await Deno.mkdir(outDir, { recursive: true })
await Deno.writeTextFile(join(outDir, "program.yaml"), header + new Document(program).toString({ lineWidth: 120, indent: 2 }))
console.log(unmapped.length ? `unmapped: ${unmapped.join(", ")}` : "all keys mapped")
