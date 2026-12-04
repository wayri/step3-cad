/* SPDX-License-Identifier: MPL-2.0 */
'use strict';

function adaptStepMeshes(result) {
  if (result?.success !== true || !Array.isArray(result.meshes)
      || result.meshes.length < 1 || result.meshes.length > 1024) {
    throw new Error('STEP did not produce between 1 and 1,024 components.');
  }

  let vertexCount = 0;
  let triangleCount = 0;
  return result.meshes.map((mesh, index) => {
    const coordinates = mesh?.attributes?.position?.array;
    const triangles = mesh?.index?.array;
    const normals = mesh?.attributes?.normal?.array;
    if (!Array.isArray(coordinates) || !coordinates.length || coordinates.length % 3
        || !Array.isArray(triangles) || !triangles.length || triangles.length % 3) {
      throw new Error('STEP returned malformed mesh buffers.');
    }
    const vertices = coordinates.length / 3;
    vertexCount += vertices;
    triangleCount += triangles.length / 3;
    if (vertexCount > 500000 || triangleCount > 500000) {
      throw new Error('STEP exceeds 500,000 vertices or triangles.');
    }
    if (!coordinates.every(value => Number.isFinite(value) && Math.abs(value) <= 1e6)
        || !triangles.every(value => Number.isSafeInteger(value) && value >= 0 && value < vertices)
        || (normals != null && (!Array.isArray(normals) || normals.length !== coordinates.length
          || !normals.every(Number.isFinite)))) {
      throw new Error('STEP returned invalid mesh geometry.');
    }
    const color = Array.isArray(mesh.color) && mesh.color.length === 3
      && mesh.color.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
      ? mesh.color : [0.65, 0.68, 0.7];

    return {
      name: mesh.name || 'Component ' + (index + 1),
      color,
      positions: Float32Array.from(coordinates),
      normals: normals == null ? null : Float32Array.from(normals),
      index: Uint32Array.from(triangles),
    };
  });
}
