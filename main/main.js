#!/usr/bin/env -S deno run --allow-all
import { Command } from "jsr:@cliffy/command@1.0.0-rc.7"
import { checkProgram } from "./check.js"
import { decodeWith } from "./data.js"
import { sha256Hex } from "./refs.js"
import { rehash } from "./rehash.js"
import { resolveYaml } from "./resolve.js"

function report({ errors, notes }) {
    for (const note of notes) {
        console.log(`note: ${note}`)
    }
    for (const error of errors) {
        console.log(`error: ${error}`)
    }
}

await new Command()
    .name("treaty")
    .description("Check Treaty program files, and data against their encodings.")
    .command("check", "Check a program file: its standards, encodings and every reference's hash.")
    .arguments("<program:string>")
    .option("--offline", "Don't fetch urls (their hashes and contents go unchecked).")
    .action(async (options, program) => {
        const result = await checkProgram(program, options)
        report(result)
        console.log(result.errors.length ? `${result.errors.length} error(s)` : "ok")
        Deno.exit(result.errors.length ? 1 : 0)
    })
    .command("data", "Check a data file against one of the program file's named encodings.")
    .arguments("<program:string> <encoding:string> <file:string>")
    .option("--offline", "Don't fetch urls.")
    .option("--print", "Print the decoded value.")
    .action(async (options, program, encodingName, file) => {
        const result = await checkProgram(program, options)
        if (result.errors.length) {
            report(result)
            console.log("the program file has errors; fix those first")
            Deno.exit(1)
        }
        const compiled = result.table.get(encodingName) ?? (encodingName.includes(".") ? await result.compileName(encodingName) : null)
        if (!compiled) {
            console.log(`error: no encoding named ${encodingName} in ${program}`)
            Deno.exit(1)
        }
        const notes = []
        try {
            const value = decodeWith(compiled.node, await Deno.readFile(file), notes)
            notes.forEach((note) => console.log(`note: ${note}`))
            if (options.print) {
                console.log(Deno.inspect(value, { depth: 6, colors: false, iterableLimit: 20 }))
            }
            console.log(`ok: ${file} is ${encodingName}`)
        } catch (error) {
            notes.forEach((note) => console.log(`note: ${note}`))
            console.log(`error: ${error.message}`)
            Deno.exit(1)
        }
    })
    .command("resolve", "Print a program file as JSON, with every !cel value computed.")
    .arguments("<program:string>")
    .action(async (_options, program) => {
        const { value, errors } = resolveYaml(await Deno.readTextFile(program))
        if (errors.length) {
            errors.forEach((error) => console.log(`error: ${error}`))
            Deno.exit(1)
        }
        console.log(JSON.stringify(value, null, 4))
    })
    .command("rehash", "Update the sha256 beside every path: reference in these YAML files or folders (until nothing changes).")
    .arguments("<paths...:string>")
    .action(async (_options, ...paths) => {
        const changed = await rehash(paths)
        changed.forEach((file) => console.log(`updated ${file}`))
        console.log(`${changed.length} file(s) updated`)
    })
    .command("hash", "Print a file's sha256, as references want it.")
    .arguments("<file:string>")
    .action(async (_options, file) => {
        console.log(await sha256Hex(await Deno.readFile(file)))
    })
    .parse(Deno.args)
