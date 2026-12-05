# step3 CAD inspection archive, version 1

A `.step3` file contains the original STEP assembly and one named inspection view. Chrome opens it locally through the bundled STEP decoder. In the local workspace, the same archive opens through the available geometry engine.

Existing `.step1` files with `format: "STEP1"` continue to open in the current viewer and MCP reader. Saving a view creates a new `.step3` file and leaves the original archive intact.

Version 1 uses an ordinary ZIP archive with two stored members, in this order.

| Member | Contents |
| --- | --- |
| `manifest.json` | UTF-8 JSON with `format: "STEP3"`, `version: 1`, `units: "mm"`, source name and SHA-256, and the inspection view. |
| `assembly.step` | Unmodified bytes of the STEP or STP file originally opened. Extract this member to open the assembly in FreeCAD. |

The writer emits a single-disk, comment-free ZIP with uncompressed members, no extra fields, and no data descriptors. The reader verifies member names and order, offsets, lengths, CRC-32 checksums, and the source SHA-256 before opening the embedded model. The geometry limit is 8 MiB and the manifest limit is 512 KiB.

The inspection view stores the camera position, target, up direction and visible vertical span in model coordinates. It also stores component visibility, selected component, selection filter, edge display, and section state with its axis, offsets and optional attached component. A component reference pairs its decoder ID with its bounds in world coordinates. A different decoder may resolve a reference only if the world bounds match one component within 0.05 mm. Ambiguous references are reported rather than assigned to a different component.

The optional `view.annotations` array stores pen strokes, arrows, and labels for that camera view. Mark coordinates are relative to the viewport center, measured in multiples of viewport height. This keeps marks aligned with the same orthographic view when its window size changes. The field is optional in version 1, so earlier unannotated projects still open.

Open a STEP assembly and use **Save and export → Save inspection project**. The archive is a snapshot. The viewer derives geometry again from the embedded STEP. Motion projects, editable recipes, drawing sheets, and FreeCAD feature history keep their existing formats for this version. FreeCAD opens the extracted STEP member directly. A FreeCAD add-on for reading the full archive remains separate.
