# step3 CAD inspection archive, version 1

A `.step3` file contains the original STEP assembly and a current inspection view, with up to 24 saved review views. Chrome opens it locally through the bundled STEP decoder. In the local workspace, the same archive opens through the available geometry engine.

Existing `.step1` files with `format: "STEP1"` continue to open in the current viewer and MCP reader. Saving a view creates a new `.step3` file and leaves the original archive intact.

Studio components may include an optional `materialOverride` with a material name and positive `densityKgM3` up to 1,000,000. A temporary analysis override is never saved as an assigned material.

Version 1 uses an ordinary ZIP archive with two stored members, in this order.

| Member | Contents |
| --- | --- |
| `manifest.json` | UTF-8 JSON with `format: "STEP3"`, `version: 1`, `units: "mm"`, source name and SHA-256, and the inspection view. |
| `assembly.step` | Original STEP or STP bytes for imported inspections, or generated faceted STEP for new Assembly Studio designs. |

For a new design, choose **New project**, enter a name and choose a template. Use **Arrange** to select, rename, move or duplicate components. Save with **Ctrl+S** or download a copy from Export. Add at least one part to save a blank design.

Experimental Assembly Studio projects include `view.studio` version 1. The viewer restores the origin in mm, indexed local meshes, names, linear RGB colors, translations and quaternions. Visibility, camera and reviews use the inspection view. The generated STEP includes hidden components. The design limit is 80,000 triangles subject to the manifest size limit. Feature history, motion definitions and constraints are excluded.

The writer emits a single-disk, comment-free ZIP with uncompressed members, no extra fields, and no data descriptors. The reader verifies member names and order, offsets, lengths, CRC-32 checksums, and the source SHA-256 before opening the embedded model. The container allows a STEP payload up to 1 GiB and a manifest up to 4 MiB. Individual decoders and tools may enforce smaller geometry limits. Older viewers may reject manifests over their 512 KiB limit.

The inspection view stores the camera position, target, up direction and visible vertical span in model coordinates. It also stores component visibility, selected component, selection filter, edge display, and section state with its axis, offsets and optional attached component. A component reference pairs its decoder ID with its bounds in world coordinates. A different decoder may resolve a reference only if the world bounds match one component within 0.05 mm. Ambiguous references are reported rather than assigned to a different component.

The optional `view.annotations` array stores pen strokes, arrows, and labels for that camera view. Mark coordinates are relative to the viewport center, measured in multiples of viewport height. This keeps marks aligned with the same orthographic view when its window size changes. The field is optional in version 1, so earlier unannotated projects still open.

The optional `view.review` object contains a `views` array of complete inspection views and an `active` zero-based index or `null`. Each saved view has its own camera, visibility, section, appearance, and markup. Gallery entries cannot contain nested galleries. Existing single-view archives open with their original markup and an empty gallery.

Open a STEP assembly, select **Review**, and save each annotated view. Download the interactive `.step3` or save it through the system file picker. **Download visual review** creates a standalone HTML report with embedded annotated renders and text labels. Recipients can open it offline in a browser and print it to PDF. Visual reports are available for other 3D model formats as well. The archive is a snapshot. The viewer derives geometry again from the embedded STEP. Motion projects, editable recipes, drawing sheets, and FreeCAD feature history keep their existing formats for this version. FreeCAD opens the extracted STEP member directly. A FreeCAD add-on for reading the full archive remains separate.

## Editable face profiles

Select **Surface**, click a planar face, and choose **Download face DXF** or
**New project from face** under Properties. The extraction includes the outer
contour and holes in face-local millimetres. The native engine retains lines,
circles and circular arcs in the DXF. Browser boundaries and unsupported native
curves are approximated from sampled geometry.

**Save profile project** creates an editable .step3-profile.json with the name,
plane, offset and contours. Reopen it to edit coordinates or extrude again.
Export generated 3D geometry through the assembly export tools. Profiles with
holes support extrusion. Revolve currently uses a single contour.
