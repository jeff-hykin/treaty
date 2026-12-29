# Treaty specification (draft 0.2)

A program file (`program.yaml`) says what one program promises and what it needs. It lists the **standards** the
program follows (each with details a JSON Schema checks), and names the **encodings**: the data formats of everything
it reads and writes. Every file it relies on is pinned by sha256, so the program file is the whole contract:
two programs agree when their files say they do.

Treaty defines data formats. How to read or write a format is up to each library and language.

Open problems and the reasoning behind each rule are in [docs/problems.md](docs/problems.md).

## The program file

YAML, with these top-level keys:

| key | required | what |
|---|---|---|
| `name` | yes | the program's name |
| `version` | yes | the program's version, semver (`1.2.3`) |
| `follows` | yes | the standards the program follows, each with its details |
| `encodings` | no | named encodings the rest of the file (and its importers) refer to |
| `imports` | no | encoding libraries, by alias: `{alias: {url\|path, sha256}}` |
| `standards` | yes if `follows` is non-empty | where each followed standard lives, with its hash |

```yaml
name: box-filter
version: 0.1.0

follows:
  - dimos-module@2.0.0:
      modules:
        PointCloudBoxFilter:
          runs: { python: "dimos.mapping.pointclouds.box_filter:PointCloudBoxFilter" }
          inputs:
            cloud: !encoding msgs.sensor_msgs.PointCloud2

imports:
  msgs: { path: ../../dimos/messages/index.yaml, sha256: 6b56fbc0... }

standards:
  dimos-module@2.0.0: { path: ../../dimos/standards/dimos-module-2.0.0.yaml, sha256: 5a19... }
```

### follows

A list of single-key maps. The key is `<standard>@<exact semver>`; the value is the details, which the standard's
schema checks. Each key appears once: when a program has several of a thing (modules, HTTP providers it calls), the
standard's details hold all of them, keyed by name. Each key needs an entry in `standards`.

### The !encoding tag

One of the two YAML tags (the other is `!cel`). It marks a value inside the details as an encoding expression. A standard's schema sees each
tagged value as `{"!encoding": <expression>}`, so it says where an encoding goes with
`{"type": "object", "required": ["!encoding"]}`. Encoding expressions nested inside other encodings' details (a
module-ref's protocols) are tagged the same way.

### The !cel tag

`!cel <expression>` is a value computed from other values of the program file, with
[CEL](https://github.com/google/cel-spec). Two variables:

- `doc`: the whole program file, with `follows` as a map by its keys:
  `doc.follows["nix-package@1.0.0"].packages["x86_64-linux"]`, `doc.encodings.Config[1].schema`
- `self`: the map or list the value sits in (`!cel self.base + 1` beside `base: 7000`)

```yaml
packages:
  x86_64-linux: dimos-livox
  aarch64-darwin: !cel self["x86_64-linux"]
rate_hz: !cel doc.encodings.Config[1].schema.properties.frequency.default
```

A `!cel` value may read other `!cel` values, so values are computed in dependency order, and the references must form
a DAG: a value that reads itself, directly or through others, is an error naming the loop (`x -> y -> x`). Reading a
map or list reads everything in it (`self` beside the value reads the value itself), and a path is followed only as far
as its keys are literals (`doc.follows[name].x` reads all of `doc.follows`). YAML integers are CEL `int`s, other
numbers `double`s. Everything else (standard schemas, links, encodings) sees the computed values. `!cel` is computed
in program files only.

## References and hashes

Anything outside the file is referenced as `{url: ..., sha256: ...}` or `{path: ..., sha256: ...}`. A path is relative
to the file that contains it. `sha256` is the lowercase hex sha256 of the referenced file's bytes. The hash is the
identity: a referenced file never changes; a new version is a new file with a new hash, and the referring file is
edited to point at it. A URL should name an immutable revision (a commit, not a branch); when it doesn't, the hash
still catches a change.

There is no lock file: the program file changes only when the program does.

Tools may cache fetched files by hash (main.js keeps them in `.cache/`), since a hash names exactly one file.
`main.js rehash <files or folders>` rewrites the sha256 beside every `path:` reference to the file's current hash,
repeating until nothing changes, so editing a library or standard is one command.

## Standards

A standard is a YAML (or JSON) file ([standards/standard.schema.json](standards/standard.schema.json)):

| key | required | what |
|---|---|---|
| `version` | yes | semver; must equal the version in the `follows` key |
| `schema` | yes | JSON Schema (2020-12) the details must satisfy |
| `documentation` | no | markdown text, or `{url\|path, sha256}` of a markdown file: what following it means beyond the schema |
| `requires` | no | other standards a program following this one must also follow: `name@major`, `name@major.minor` or exact |
| `links` | no | values in the details that must name another entry: `{from: <pointer>, to: <standard>@<version>, key: <pointer>}` |

A link's `from` value (each value, when the pointer reaches several) must equal a `key` value of the followed entry
of the `to` standard. Pointers are JSON Pointers where `*` reaches every value of an object or array, and `@keys`
every key of an object. Example: each of a tf entry's `/modules/@keys` must be one of the `dimos-module@2` entry's
`/modules/@keys`; each `/modules/*/runs/executable` must be one of the `nix-package@1` entry's `/executables/@keys`.

Versions follow semver: a minor version only adds (new optional fields), a major version may break. `follows`
names an exact version, so a program file says exactly which schema it was checked against.

## Encodings

An encoding says what some data is. Encodings stack: `[cbor, dimos.RpcCall, ...]` means "this is CBOR, and that
CBOR is an RPC call, and ...". Each entry narrows the ones before it. When data is checked, each layer hands the
next what it read (`json` hands on the JSON value, `lcm` the struct's fields, `gzip` the uncompressed bytes).

### Expressions

Where an encoding is expected (an `!encoding` value, an `encodings` entry, or inside either), one of:

| form | meaning |
|---|---|
| `Name` | a built-in encoding, an entry of `encodings`, or `alias.Name` from an import |
| `{use: X, ...details}` | X with its details beside it. X is one of the names above, or `{url\|path, sha256}` of an encoding file |
| `{at: [address], encodings: <expression>}` | the expression applies to one part of the data |
| `[a, b, ...]` | all of them, in order, each narrowing the ones before |
| `{one_of: [a, b, ...]}` | any one of them (a PoseStamped or null) |

An address is a list of strings. Its first string must name a part an earlier entry of the same list offers (see
Parts). Later strings walk further in; they are checked against the data, not the program file.

A name in `encodings` may not be a built-in name and may not contain a dot (dots reach into imports).

### Libraries

An encoding library is a YAML file with `encodings:` (required), and optionally `imports:`, `version:` and
`documentation:`. Importing it as `alias` makes its entries `alias.Name`; its own imports chain on
(`msgs.sensor_msgs.PointCloud2`: the alias `msgs`, whose import `sensor_msgs`, whose entry `PointCloud2`). Paths
inside a library are relative to the library. Libraries are how programs share encodings: a message catalog, a
framework's RPC conventions.

### Three kinds

1. **Unenforced**: only documentation. Nothing can check data against it; a person reads it.
2. **Atomic**: written in one of the built-in schema languages. Data conforms when that language accepts it.
   In a program file: `{use: lcm, url: ..., sha256: ...}`, or inline `{use: json-schema, schema: {...}}`.
3. **Template**: takes details, which its `details_schema` checks, so one definition serves many uses
   (`{use: dimos.RpcCall, params: [name, pose]}`). It may name parts for later entries to target, and may carry an
   atomic definition the data must also satisfy.

An encoding file (what `use: {url|path, sha256}` points at; [encodings/encoding.schema.json](encodings/encoding.schema.json)):

| key | kinds | what |
|---|---|---|
| `kind` | all | `unenforced`, `atomic` or `template` |
| `version` | all | semver |
| `documentation` | all (required for unenforced) | markdown text, or `{url\|path, sha256}` of a markdown file |
| `reads` | atomic, template | the built-in encoding the data must already be (`cbor`, `json`, ...) |
| `format` | atomic (required), template (optional) | the schema language of `definition` |
| `definition` | with `format` | the definition text (an object for `json-schema`), or `{url\|path, sha256}` of it |
| `type` | with `format` | the type within the definition, for `protobuf` and `idl-*` |
| `details_schema` | template (required) | JSON Schema for the details beside `use:` |
| `parts` | template (optional) | `{names: [...]}` or `{from_details: <JSON pointer>}` (names from a details list, each a string or a single-key map), plus `locate` |

`parts.locate` maps a part name to where it sits in the decoded value: a list of keys (map keys or array indexes as
strings), where `#` steps into a tagged value (a CBOR tag) to what it tags. A `*` entry is the pattern for every
part without its own, with `*` in the list standing for the part's name (a dataclass's fields: `["#", "1", "*"]`).
A part with no `locate` is found by
its name as a key; when it isn't one (an RPC call's params bind by position or name), checking data notes it
as not checked.

Encodings are not always enforceable. When a shape depends on the data (PointCloud2's `data` bytes are laid out by
its `fields`), write a narrower encoding for the one application that nails those fields down; if no schema
language can say it, that narrower encoding is unenforced.

### Parts

What `at:` can target:

- `json-schema`: the schema's top-level `properties`
- `lcm`: the struct's field names
- `protobuf`: the message's field names
- `kaitai`: the top-level `seq` ids
- `idl-*`: the type's member names
- `cddl`: none yet
- a template: its `parts`
- a name: the parts of what it names

### Built-in encodings

Treaty knows these natively; each is in [main/encodings/](main/encodings/). Names are lowercase and reserved.

Labels (no details; checking data means it parses):

| name | data | hands on |
|---|---|---|
| `json`, `yaml`, `toml` | text in that format | the value |
| `xml` | XML text | an object (attributes as `@_name`) |
| `cbor` | CBOR bytes | the value (tags as `{tag, value}`) |
| `utf8`, `utf16` | text in that form (utf16 little-endian) | the string |
| `base64` | base64 text | the bytes |
| `zip` | a zip archive | `{file name: bytes}` |
| `zstd`, `lz4`, `gzip` | compressed bytes | the bytes |

Schema languages (atomic; their details give the definition):

| name | details | reads | hands on |
|---|---|---|---|
| `json-schema` | `schema: {...}`, or `url\|path` + `sha256` | a value | the value |
| `cddl` | `rule: <type expression>`, or `url\|path` + `sha256` of a `.cddl` file (its first rule is the root, or `root: <rule>`); `includes:` other `.cddl` files | a value (re-encoded as CBOR) | the value |
| `lcm` | `url\|path` + `sha256` of a `.lcm` file; `includes:` the `.lcm` files its fields' types need | bytes: 8-byte fingerprint + fields | the struct's fields |
| `protobuf` | `url\|path` + `sha256` of a `.proto` file, `type: <message>` | bytes | the message's fields |
| `kaitai` | `url\|path` + `sha256` of a `.ksy` file; `includes:` the `.ksy` files its `meta.imports` name | bytes (all of them) | the `seq` fields |
| `idl-cdr` | `url\|path` + `sha256` of a `.idl` file, `type: <scoped name>` | bytes: CDR / PL_CDR with its encapsulation header | the type's fields |
| `idl-xcdr2` | same | bytes: a CDR2 kind | the type's fields |

XML and TOML schema languages (XSD, RelaxNG) are not built in; use the label, or an unenforced encoding.

## main/main.js

- `check <program>` (`--offline` skips fetching URLs not already cached):
  - the file's shape; every `follows` key has a `standards` entry whose hash, schema and version match, and the
    details satisfy its schema; `requires` and `links` hold
  - every encoding expression: names and imports resolve, built-in and template details satisfy their schemas,
    referenced files match their hashes, encoding files and libraries have the right shape, definitions parse
    (JSON Schemas compile, CDDL compiles, `.lcm` / `.proto` / `.ksy` / `.idl` parse), `at:` addresses are lists of
    strings whose first string names a part, no table entry refers back to itself
- `data <program> <Name> <file>` (`--print`): checks a file against an encoding (a table entry or `alias.Name`),
  layer by layer, and says which layers it could not check
- `resolve <program>`: prints the program file as plain JSON, every `!cel` value computed (`!encoding` values stay
  `{"!encoding": ...}`); `resolveYaml(text)` in `main/resolve.js` does the same from JS
- `rehash <files or folders>`, `hash <file>`
