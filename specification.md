# Treaty specification (draft 0.1)

## Program file

A program file is YAML. Top-level keys:

| key | required | what |
|---|---|---|
| `name` | yes | the program's name |
| `version` | yes | the program's version, semver (`1.2.3`) |
| `follows` | yes | list of standards the program follows, each with its details |
| `encodings` | no | named encodings the rest of the file refers to |
| `standards` | yes if `follows` is non-empty | where each followed standard lives, with its hash |

```yaml
name: box-filter
version: 0.1.0

follows:
  - dimos-module@1.3.0:
      inputs:
        cloud: !encoding PointCloud2

encodings:
  PointCloud2: { use: lcm, path: ../msgs/PointCloud2.lcm, sha256: cac2c1e0... }

standards:
  dimos-module@1.3.0: { path: ../standards/dimos-module/1.3.0.yaml, sha256: 5a19... }
```

`follows` is a list of single-key maps. The key is `<standard>@<exact semver>`; the value is the details,
which the standard's JSON schema checks. Each key must have an entry in `standards`.

The only YAML tag is `!encoding`. It marks a value as an encoding expression (see below). When a standard's
schema checks the details, each `!encoding` value is seen as `{"!encoding": <expression>}`, so a schema can
require one with `{"type": "object", "required": ["!encoding"]}`.

## References and hashes

Anything outside the file is referenced by `url` or `path` (relative to the file referring to it) plus
`sha256`, the lowercase hex sha256 of the referenced file's bytes. The hash is the identity: a referenced
file never changes; a new version is a new file with a new hash, and the program file is edited to point at it.
URLs should name an immutable revision (a commit, not a branch).

## Standards

A standard is a YAML (or JSON) file:

| key | required | what |
|---|---|---|
| `version` | yes | semver; must equal the version in the `follows` key |
| `schema` | yes | JSON Schema (2020-12) the details in `follows` must satisfy |
| `documentation` | no | markdown text, or `{path\|url, sha256}` of a markdown file |

What a standard means beyond its schema (behaviour, timing, how the program is run) is in its documentation.
[standards/standard.schema.json](standards/standard.schema.json) is the schema of a standard file.

## Encodings

An encoding says what some data is: it defines a data format. How to read or write that format is up to
each library and language; Treaty only says what conforming data looks like.

Encodings stack: `[cbor, RpcCall, ...]` means "this is CBOR, and that CBOR is an RPC call, and ...".
Each entry narrows the ones before it. When data is checked, each layer hands the next what it read
(`json` hands on the JSON value, `lcm` the struct's fields, `gzip` the uncompressed bytes).

### Encoding expressions

Where an encoding is expected (an `!encoding` value, an `encodings` table entry, or inside either), one of:

| form | meaning |
|---|---|
| `Name` | a built-in encoding, or an entry of the `encodings` table |
| `{use: X, ...details}` | X with its details beside it. X is a built-in name, a table entry name, or `{url\|path, sha256}` of an encoding file |
| `{at: [address], encodings: <expression>}` | the expression applies to one part of the data |
| `[a, b, ...]` | all of them, in order, each narrowing the ones before |

An address is a list of strings. Its first string must name a part an earlier entry of the same list
offers (see Parts). Later strings walk further in; they are not checked yet.

### Three kinds

Every encoding is one of three kinds.

1. **Unenforced**: only documentation. Nothing can check data against it; a person reads the markdown.
   Example: "these bytes are an H.264 stream from camera 2, keyframe every 30 frames".
2. **Atomic**: written in one of the built-in schema languages (`json-schema`, `cddl`, `lcm`, `idl-cdr`,
   `idl-xcdr2`, `kaitai`, `protobuf`). Data conforms when that language's checker accepts it.
   In a program file this is `{use: lcm, url: ..., sha256: ...}` or an inline `{use: json-schema, schema: {...}}`.
3. **Template**: takes details, which its `details_schema` (JSON Schema) checks, so one definition serves many
   uses (`{use: RpcCall, params: [name, pose]}`). It may name parts for later entries to target, and may carry
   an atomic definition the data must also satisfy.

An encoding file (what `use: {url|path, sha256}` points at) is YAML:

| key | kinds | what |
|---|---|---|
| `kind` | all | `unenforced`, `atomic` or `template` |
| `version` | all | semver |
| `documentation` | all (required for unenforced) | markdown text, or `{path\|url, sha256}` of a markdown file |
| `reads` | atomic, template | the encoding the data must already be (`cbor`, `json`, ...), so a stack can be checked |
| `format` | atomic (required), template (optional) | the schema language of `definition` |
| `definition` | with `format` | the definition text (an object for `json-schema`), or `{path\|url, sha256}` of it |
| `type` | with `format` | the type within the definition, for `protobuf` and `idl-*` |
| `details_schema` | template (required) | JSON Schema for the details beside `use:` |
| `parts` | template (optional) | `{names: [...]}`, or `{from_details: <JSON pointer>}`: the part names come from a details list (each a string, or a single-key map whose key is the name) |

[encodings/encoding.schema.json](encodings/encoding.schema.json) is the schema of an encoding file.

Encodings are not always enforceable by a program. When a shape depends on the data (PointCloud2's `data`
bytes are laid out by its `fields`), write a narrower encoding for the one application that nails those
fields down; if no schema language can say it, that narrower encoding is unenforced.

### Parts

Parts are what `at:` can target:

- `json-schema`: the schema's top-level `properties`
- `lcm`: the struct's field names
- `protobuf`: the message's field names
- `kaitai`: the top-level `seq` ids
- `idl-*`: the type's member names
- `cddl`: none yet
- a template: its `parts`
- a table entry: the parts of the expression it names

### Built-in encodings

Treaty knows these natively; each is a file in [main/encodings/](main/encodings/). Names are lowercase and
reserved (a table entry may not reuse one).

Labels (no details; checking data means it parses):

| name | data |
|---|---|
| `json`, `yaml`, `toml`, `xml` | text in that format |
| `cbor` | CBOR bytes |
| `utf8`, `utf16`, `base64` | text in that form |
| `zip`, `zstd`, `lz4`, `gzip` | compressed bytes |

Schema languages (atomic; details give the definition):

| name | details |
|---|---|
| `json-schema` | `schema: {...}` inline, or `url\|path` + `sha256` |
| `cddl` | `rule: <cddl text>` inline, or `url\|path` + `sha256` |
| `lcm` | `url\|path` + `sha256` of a `.lcm` file; `includes:` lists the `.lcm` files of struct fields' types |
| `idl-cdr`, `idl-xcdr2` | `url\|path` + `sha256` of a `.idl` file, `type: <scoped name>` |
| `kaitai` | `url\|path` + `sha256` of a `.ksy` file |
| `protobuf` | `url\|path` + `sha256` of a `.proto` file, `type: <message name>` |

`cddl` and `json-schema` check a value an earlier layer read (put `cbor`, `json`, ... before them).
`lcm`, `protobuf` and `kaitai` read bytes. `lcm` checks the 8-byte fingerprint, then every field.

`idl-cdr` and `idl-xcdr2` read bytes that start with the 4-byte CDR encapsulation header; each refuses the other's kinds
(`idl-cdr`: CDR and PL_CDR; `idl-xcdr2`: the CDR2 kinds).

XML and TOML schema languages (XSD, RelaxNG) are not built in; use the label, or an unenforced encoding.

## What `main/main.js` checks

- the file parses; `name`, `version` (semver), `follows`, `encodings`, `standards` have the right shapes
- every `follows` key has a `standards` entry; that file's hash matches, it satisfies the standard schema,
  its version equals the key's, and the details satisfy its schema
- every encoding expression: names resolve, `use:` targets resolve, built-in and template details satisfy
  their schemas, referenced files match their hashes, encoding files satisfy the encoding schema,
  inline JSON Schemas compile, `at:` addresses are lists of strings whose first string names a known part
- no cycles among table entries

`--offline` skips url fetches (their hashes are then unchecked).

`main.js data <program> <Name> <file>` checks a file against the `encodings` entry `Name`, layer by layer.
An `at:` is followed when its address is a key of the value at that point (a JSON object, an LCM struct);
otherwise (a template's parts, such as an RPC call's params) it is noted as not checked.
`main.js hash <file>` prints a file's sha256.
