# Treaty

A program file (`program.yaml`) says what a program promises and what it needs: the standards it follows,
and the exact encoding of every piece of data it reads or writes.

- [specification.md](specification.md): the program file, standards and encodings
- `main/main.js`: checks a program file (`deno run -A main/main.js check examples/modules/box-filter/program.yaml`), or data against one of its encodings (`main.js data`), or prints it as JSON with its `!cel` values computed (`main.js resolve`)
- `main/encodings/`: the built-in encodings (json, yaml, toml, xml, cbor, cddl, json-schema, lcm, protobuf, kaitai, idl, ...)
- `standards/`: what a standard definition must contain
- `encodings/`: what an encoding definition must contain
- `examples/dimos/`: dimos's standards (modules, tf, hardware, Desktop apps, HTTP, zenoh, nix) and encoding libraries (every message type)
- `examples/modules/`, `examples/apps/`: dimos modules and DimOS Desktop apps as program files
- `docs/problems.md`: what is solved, what is proposed
- `scripts/dimos_messages.js`: regenerates the message libraries from a dimos commit
