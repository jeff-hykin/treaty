# Problems and solutions

What writing real programs (examples/modules, examples/apps) in Treaty runs into, and what to do about each.
**Solved** means the spec and main.js do it now; **proposed** means it is designed here but not built.

## Solved

**Every program re-declared the same message types.** Ten modules each pinning PointCloud2's .lcm (plus its includes)
by url and hash is hundreds of repeated lines, and one dimos commit bump means editing every one.
Solution: encoding libraries (`imports:`). [examples/dimos/messages/](../examples/dimos/messages/) is generated from a
dimos commit by `scripts/dimos_messages.js` (213 types); a program imports `index.yaml` once and writes
`msgs.sensor_msgs.PointCloud2`. Framework conventions (dimos's RPC call, message-in-CBOR, module-ref) live in
[examples/dimos/encodings/index.yaml](../examples/dimos/encodings/index.yaml) the same way.

**Editing a shared file breaks every hash that points at it.** Solution: `main.js rehash <folders>` rewrites the
sha256 beside each `path:` reference, repeating until nothing changes (a library's hash changes when its files do).

**Checking fetched every url every time.** Solution: a cache of fetched files keyed by sha256 (`.cache/`). A hash
names exactly one file, so the cache can't go stale, and `--offline` works for anything fetched once.

**Standards depend on each other.** A tf entry means nothing without the module it describes; a hardware entry needs
the tf entry. Solution: a standard's `requires:` lists the standards a program must also follow.

**Entries refer to each other by name, with nothing checking the name.** Solution: a standard's `links:` (a value in
the details must equal a value in another standard's entry: tf `/modules/@keys` → dimos-module `/modules/@keys`; a
module's `/modules/*/runs/executable` → nix-package `/executables/@keys`).

**A template's parts (MsgValue's LCM bytes) couldn't be reached in real data.** The part names were known, so the
program file was checked, but the data layer looked for a key `lcm` that doesn't exist (the value is
`tag 4047 [class, bytes]`). Solution: `parts.locate` (`lcm: ["#", "1"]`: into the tag, then item 1).

**Encodings inside a template's details went unchecked.** A module-ref's protocol lists RPCs with `!encoding` args;
those weren't compiled. Solution: a template use compiles every `!encoding` in its details.

**One program, several modules.** A crate with an XArm6 and an XArm7 module, or a Python package with five modules.
Solution: a standard is followed once; dimos-module's details hold every module, keyed by class name (http-client's
hold every provider, the same way). A repeated `follows` key is an error.

**LCM int64 and big CBOR integers are BigInt, which JSON Schema has no type for.** Solution: the json-schema layer
checks a BigInt as a number when it fits in 2^53, and as a string (so `type: integer` fails loudly) when it doesn't.

**A value that is one of several encodings.** A planner's `nav_vlm` returns a PoseStamped or null. Solution:
`{one_of: [a, b, ...]}`; data conforms when any choice accepts it.

**CDDL files couldn't share rules or pick their root.** Nine manipulation result files repeated the same rules.
Solution: cddl details take `includes:` (other .cddl files) and `root:` (the rule data must match).

**Only dimos's message tag had a template.** Python enums (tag 4046), dataclasses and pydantic models (4048, 4049)
and numpy arrays (4044) arrive in RPC arguments and returns too. Solution: `dimos.Enum`, `dimos.Dataclass`,
`dimos.NdArray` templates, whose parts (`value`, each field, `dtype`/`shape`/`data`) are located in the tag. A
template's `locate` may give a `*` pattern for parts named by its details (each dataclass field).

**Agent skill calls carry an argument the code never declares** (`_mcp_context`, added by the MCP server).
Solution: RpcCall params take `keyword_only`, and `dimos.McpContext` is the argument's encoding; dimos-module skills
take `uses` and `lifecycle` (call / background).

**Python's `IO[...]` streams** are read and written by one module. Solution: dimos-module `io:`.

**Every app wrote its own PNG, JPEG and MCAP encoding.** Solution: [examples/media/](../examples/media/), a shared
library. PNG, JPEG and MCAP are checked by Kaitai Struct's own format descriptions (with their `meta.imports`,
given as kaitai `includes:`); MJPEG streams, Rerun .rrd and H.264 are unenforced.

**A zenoh rule covering several message types could hold only one encoding,** and the gateway converts some streams
(camera images arrive as H.264). Solution: zenoh-acl rules take `encodings:` per key expression and `delivers:`
(what the page really receives). The standard also says what Desktop grants without asking (an app's own frontend
topics), which made deny-all rules look wrong.

**Calls to another app couldn't say their body formats** (Controller's MCAP download). Solution: http-client endpoints
take `request:` and `response:` encodings.

**WebSockets and server-sent events had no place in OpenAPI.** Solution: an operation's `x-stream: {kind,
receives, sends}` (Go2 Ctrl's video WebSocket is a Kaitai-described frame wrapping an H.264 access unit).

**Frame names and edges that depend on config** (GO2's `odom_frame_id`, edges only while `publish_tf`). Solution:
dimos-tf-module frames take `{config, default}` and edges `{edge, when}`.

**dimos builds Rust crates with `nix build -f native/rust <crate>`, not a flake.** Solution: nix-package `file:`.

**The converter dropped every comment, and denied zenoh to apps that never asked.** Solution: it moves YAML nodes
(comments travel with them), and writes no zenoh-acl entry for a file without a zenoh section from spec v1.2 on
(and allow-all before it, as Desktop does).
**A value repeated in several places, or derived from another standard's value.** Solution: `!cel <expression>`
computes it from `doc` (the whole file) or `self` (the map it sits in); a value is computed when first read, and a loop found
while computing is an error.

## Proposed

**An RPC call's params bind by position or by name, so a static `locate` can't find them.** The program file is
checked (each `at:` names a param), but data isn't. Solution: a template may name an implementation
(`implementation: dimos-rpc-call`) that a checker knows in code; a checker without it notes "not checked". The
template's own hash is still the identity, so two checkers can't disagree about what it means, only about how much
of it they check.

**Nothing checks two programs against each other.** The point of a contract is that a consumer's needs are a subset
of a provider's promises: an app's `http-client` endpoints exist in the provider's `http-api`; a module-ref's
protocol is implemented by the module it names; a zenoh-acl key matches some module's output and the rule's encoding
equals that output's. Solution: `main.js match <program files...>`, driven by pairs a standard declares
(`pairs: [{consumer: http-client@1, provider: http-api@1, by: /provider, rule: <name of a built-in matcher>}]`).
Matching encodings needs the next item.

**An encoding expression has no identity of its own.** Files have hashes, but `[cbor, {use: dimos.RpcCall, params:
[name]}, ...]` doesn't, so "the same encoding" can only be decided by comparing structures. Solution: the identity of
an expression is the sha256 of its canonical form (RFC 8785 JSON) after every name is replaced by what it resolves to
and every file reference by its hash. Two programs agree on a stream when the hashes are equal.

**Version ranges are strings nobody evaluates.** `follows` names exact versions, but consumers state ranges
(`zenoh-acl.gateway: ">=0.5 <0.6"`, `http-client.version`). Solution: one range grammar (npm's semver ranges), and
`match` checks the provider's version is in the consumer's range.

**Meaning beyond shape: units, frames, rates, timestamps, quality of service.** A Twist in m/s or ft/s has the same
bytes. Solution: say it where it is checkable (json-schema bounds, an `at:` narrowing to a frame_id pattern), as a
standard's details where it is a promise (`rate_hz` on a dimos stream), and as an unenforced encoding otherwise. A
runtime checker (`main.js watch <program> <stream>`: subscribe and check samples and rates against the file) would
make the promises testable.

**Data-dependent layouts.** PointCloud2's `data` is laid out by its own `fields`, which no schema language can say
in general. Solution (decided): a narrower encoding per application. Often it is checkable: a lidar's XYZI cloud is
`[msgs.sensor_msgs.PointCloud2, {at: [data], encodings: {use: kaitai, path: xyzi.ksy, ...}}]` with a .ksy that reads
`float32 x, y, z, intensity` until the end; only truly open layouts are unenforced.

**Transport framing is not an encoding.** The same LCM bytes travel as an LCM multicast channel `topic#pkg.Type` or a
zenoh key `dimos/<topic>/<pkg>.<Type>`. The encoding is the payload; where it travels belongs to a transport standard
(`dimos-transport@1`: channel and key naming, which transports a module offers). Not written yet; dimos-module
streams say only their payloads.

**dimos RPC arguments carry Python class paths.** A message argument is `tag 4047 [python class path, LCM bytes]`,
so a Rust or C++ caller must write Python names, and Rust can't take message arguments today. Solution: tag the type's
encoding identity (the .lcm's hash, or the LCM fingerprint) instead of the class path. MsgValue would then need no
`class` detail.

**Large details inline.** An app's OpenAPI document is hundreds of lines inside program.yaml. Solution: a follows
value may be `{details: {url|path, sha256}}` (the details in a file, same check). Not built; the app examples keep
them inline.

**Private repos.** A url into a private GitHub repo needs a token. Solution: path references for vendored copies, and
checkers reading a token per host from the environment (`TREATY_TOKEN_GITHUB_COM`); the hash keeps either honest.

**Who reads the program file at runtime.** Today dimos wires streams by Python class and Desktop reads dimos.yaml.
Adoption path: Desktop reads desktop-app / http-client / http-api / zenoh-acl entries in place of dimos.yaml (a
one-to-one mapping, see examples/apps/README.md); the dimos coordinator reads dimos-module entries to wire streams by
encoding identity instead of class, which is what lets Rust and Python modules connect without a Python wrapper.

**Representation choices leak into addresses.** `at:` into XML depends on how the xml layer represents attributes
(`@_name`), into CBOR on tags being `{tag, value}`. Solution: the spec fixes each built-in's decoded shape (the
"hands on" column), so addresses mean the same in every checker.

**Rates that depend on config.** A camera's rate is its `fps` setting. Solution: `rate_hz: {config: fps}` like tf
frames; not built (the examples give the default's rate).

**Config values with no JSON form** (transforms, callables, numpy arrays in a module's config). dimos turns them into
repr strings. Solution: give them an encoding (a Dataclass, an NdArray) once dimos's config passes them as CBOR
rather than JSON; until then they are left open with a comment.

**Python-only message types** (`GraspCandidateArray`, `TrajectoryStatus`, `files.File`) have no .lcm, so the message
libraries can't name them. Solution: write them as .lcm in dimos, or as Dataclass encodings in the module's file.

**`at:` can't reach into an OpenAPI schema,** so a body that is JSON with an embedded XML string repeats the schema
in a json-schema layer. Solution: let x-encoding stand in for the whole content entry (schema included).

**CDDL has no parts,** so message bytes nested inside a CDDL-described map go unchecked. Solution: CDDL parts from the
root rule's map keys (cddl's AST has them).

**The hardware standard has no user on dimos main yet** (no module uses @native_hardware_module there; xArm's
hardware module lives on a branch). It stays as designed; the first hardware module on main is its test.
