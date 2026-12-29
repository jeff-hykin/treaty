#!/usr/bin/env -S deno run --allow-all
// Converts a DimOS Desktop app's dimos.yaml (spec v1.5 - v1.11) into a Treaty program.yaml, one standard per concern.
// Usage: scripts/dimos_yaml_to_program.js <app checkout> <out dir>
// Prints what it could not map; those keys need a person.
import { basename, join, relative, resolve } from "jsr:@std/path@1"
import { parse, stringify } from "https://esm.sh/yaml@2.6.1"

const [appDir, outDir] = Deno.args
const source = parse(await Deno.readTextFile(join(appDir, "dimos.yaml")))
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
    desktopApp.dev = source.dev
}
if (source.connects) {
    desktopApp.connects = source.connects
}
if (source.frontend?.css) {
    desktopApp.css = source.frontend.css
}
const clients = []
let zenohGateway = null
for (const [provider, value] of Object.entries(source.uses ?? {})) {
    if (provider == "@css") {
        desktopApp.css = value
        continue
    }
    if (provider == "@zenoh-gateway") {
        zenohGateway = typeof value == "string" ? value : value?.version
        continue
    }
    const client = { provider }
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
            desktopApp.env = { ...(desktopApp.env ?? {}), ...value.env }
        }
        endpoints = value.endpoints ?? null
        for (const key of Object.keys(value)) {
            if (!["version", "env", "endpoints", "optional"].includes(key)) {
                unmapped.push(`uses.${provider}.${key}`)
            }
        }
    }
    if (endpoints?.length) {
        client.endpoints = endpoints
    }
    if (client.endpoints || client.version) {
        clients.push(client)
    }
}
const provides = source.provides ? structuredClone(source.provides) : null
if (provides?.["x-private"]) {
    desktopApp.private = provides["x-private"]
    delete provides["x-private"]
}
follows.push({ "desktop-app@1.0.0": desktopApp })
for (const client of clients) {
    follows.push({ "http-client@1.0.0": client })
}
if (provides) {
    follows.push({ "http-api@1.0.0": provides })
}
if (source.zenoh || zenohGateway) {
    const acl = {}
    if (zenohGateway) {
        acl.gateway = zenohGateway
    }
    acl.default_permission = source.zenoh?.default_permission ?? "deny"
    for (const side of ["read", "write"]) {
        if (source.zenoh?.[side]) {
            acl[side] = source.zenoh[side]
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
        nix.caches = source.caches
    }
    if (source.nix?.cache) {
        nix.prebuilt = source.nix.cache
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
await Deno.writeTextFile(join(outDir, "program.yaml"), header + stringify(program, { lineWidth: 120, indent: 2 }))
console.log(unmapped.length ? `unmapped: ${unmapped.join(", ")}` : "all keys mapped")
