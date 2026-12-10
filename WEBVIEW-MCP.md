# step3c WebView MCP

Run `python -B step1_mcp.py --webview` from the inspection directory to expose a single `step3c_webview` tool over MCP stdio. This mode requires a client that reads `structuredContent`. Use `--project ALIAS=FILE.step3` to share a portable project. `.step1` archives also work. To share saved documents and active native jobs, set `--port PORT` to the running local viewer and repeat `--document-id ID` or `--job-id ID` for each allowed source. Without `--webview`, the existing MCP startup and tool contracts apply.

The tool takes `operation` and an optional `args` object. Discover options before requesting a specific operation.

```json
{"operation":"catalog.list","args":{"limit":5}}
{"operation":"catalog.describe","args":{"name":"job.gap"}}
{"operation":"scope.list"}
{"operation":"project.reviews","args":{"alias":"review"}}
{"operation":"project.review","args":{"alias":"review","index":0}}
{"operation":"job.parts","args":{"id":"cccccccccccccccccccccccccccccccc"}}
{"operation":"job.faces","args":{"id":"cccccccccccccccccccccccccccccccc","part":0}}
{"operation":"job.gap","args":{"id":"cccccccccccccccccccccccccccccccc"}}
```

Catalog and scope pages return `nextOffset`. A capability marked `configured` has at least one source of that type in the session's allowlist. The read itself determines whether the source, server and result are still available. Detailed operation schemas are returned individually. Active job IDs depend on that viewer session. Metadata responses through the viewer use a 5 MiB upstream read limit, and WebView tool results have a 32 KiB serialized payload limit.

## Current coverage

| Operation | Source and result | Verification |
| --- | --- | --- |
| `catalog.list`, `catalog.describe`, `scope.list` | Versioned catalog, on-demand schemas and sharing scope | MCP stdio pagination, discovery, malformed request and unconfigured source checks |
| `project.inspect` | Shared `.step3` or `.step1` archive, verified embedded STEP digest and saved view summary | MCP stdio reads and compares both archive generations, rejects an unshared alias and path input. Legacy hash rejection shares the same archive handler. |
| `project.reviews`, `project.review` | List saved review names and annotation counts, then read one view's camera, section, labels and optional markup by its index | HTTP and MCP use the same archive reader and operation catalog |
| `document.inspect` | Shared mech Step document, recipe counts, revision and linked drawing state | MCP stdio through the viewer's existing local HTTP handler and document store |
| `job.status` | Shared native job, source format, geometry kind, part and triangle counts, and available display tessellation fields | MCP stdio through the viewer's native job route using seeded job output |
| `job.parts`, `job.faces` | Page through part IDs and available dimensions, then inspect a part's surface IDs and areas | MCP stdio pagination and denial of unshared job IDs using seeded job output |
| `job.gap` | Existing static BRep result in millimeters, with job-local witness coordinates, completion flag, work counts and contact tolerance | MCP stdio through the same native gap route as the viewer using complete metadata for a partial sweep and an unavailable mesh result |

The local integration test verifies HTTP route scoping and uses seeded native results. It exercises the transport and response contract. Native computation, browser integration, authored operations, motion exports, and broader format and feature parity have separate acceptance work.
