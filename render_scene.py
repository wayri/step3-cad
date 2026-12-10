"""Build and render a scaled CAD studio scene inside Blender."""

from array import array
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector


PALETTE = (0x91B5B9, 0xB7C8D6, 0x9CB8A5, 0xC7AD86, 0x9CACC9, 0xB6A4BA, 0x8DC1B5)


def linear_rgb(hex_color):
    values = [(hex_color >> shift & 255) / 255 for shift in (16, 8, 0)]
    return [value / 12.92 if value < .04045 else ((value + .055) / 1.055) ** 2.4 for value in values]


def material(name, color, metalness, roughness):
    result = bpy.data.materials.new(name)
    result.use_nodes = True
    shader = result.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1)
    shader.inputs['Metallic'].default_value = metalness
    shader.inputs['Roughness'].default_value = roughness
    return result


def component_material(number, metadata, settings):
    finish = settings['finish']
    color = metadata.get('color') or linear_rgb(PALETTE[number % len(PALETTE)])
    metalness, roughness = .08, .6
    if finish == 'aluminum':
        color, metalness, roughness = [.67, .71, .75], .95, .29
    elif finish == 'plastic':
        color, metalness, roughness = [.06, .17, .26], 0, .41
    elif appearance := settings.get('componentAppearance', {}).get(str(number)):
        if appearance['tint']:
            color = linear_rgb(int(appearance['tint'][1:], 16))
        metalness, roughness = appearance['metalness'], appearance['roughness']
    return material(
        f'Component {number + 1}', settings.get('color', color),
        settings.get('metalness', metalness), settings.get('roughness', roughness),
    )


def add_component(folder, number, metadata, center, size, settings):
    vertices = array('f')
    indices = array('I')
    with (folder / f'mesh-{number}.bin').open('rb') as stream:
        vertices.fromfile(stream, metadata['vertexCount'] * 3)
        indices.fromfile(stream, metadata['indexCount'])
    if sys.byteorder != 'little':
        vertices.byteswap()
        indices.byteswap()
    normalized = [
        tuple((value - axis_center) / size for value, axis_center in zip(vertex, center))
        for vertex in zip(*[iter(vertices)] * 3)
    ]
    faces = list(zip(*[iter(indices)] * 3))
    if max(indices) >= len(normalized):
        raise ValueError('Model triangle references an invalid vertex.')
    mesh = bpy.data.meshes.new(f'Component {number + 1}')
    mesh.from_pydata(normalized, [], faces)
    mesh.validate()
    mesh.update()
    # STEP tessellation keeps separate vertices at BRep face boundaries.
    # Smoothing interpolates curved facets while preserving those hard edges.
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    model = bpy.data.objects.new(mesh.name, mesh)
    bpy.context.scene.collection.objects.link(model)
    model.data.materials.append(component_material(number, metadata, settings))


def aim(camera, position, back, up):
    back.normalize()
    right = up.cross(back).normalized()
    up = back.cross(right)
    camera.location = position
    camera.rotation_euler = Matrix((right, up, back)).transposed().to_euler()


def add_camera(scene, settings, center, size):
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = 'ORTHO'
    camera.data.clip_start = .001
    camera.data.clip_end = 200
    scene.camera = camera
    view = settings.get('camera')
    aspect = 1
    if view:
        # Normalize in double precision before constructing Blender float vectors.
        direction = [a - b for a, b in zip(view['position'], view['target'])]
        length = math.hypot(*direction)
        back = Vector([axis / length for axis in direction])
        normalized_target = [(axis - shift) / size for axis, shift in zip(view['target'], center)]
        if math.hypot(*normalized_target) > 100:
            raise ValueError('Camera is outside the studio scene.')
        target = Vector(normalized_target)
        position = target + back * 6
        aspect = view['aspect']
        camera.data.ortho_scale = max(.001, min(100, view['span'] / size * max(1, aspect)))
        aim(camera, position, back, Vector(view['up']))
    else:
        back = Vector((3.5, -5, 3.3))
        aim(camera, back, back.copy(), Vector((0, 0, 1)))
        camera.data.ortho_scale = 1.92
    resolution = settings['resolution']
    scene.render.resolution_x = round(resolution * min(1, aspect))
    scene.render.resolution_y = round(resolution * min(1, 1 / aspect))
    return camera


def area_light(name, position, power, size, color):
    light = bpy.data.lights.new(name, 'AREA')
    light.energy = power
    light.shape = 'DISK'
    light.size = size
    light.color = color
    source = bpy.data.objects.new(name, light)
    bpy.context.scene.collection.objects.link(source)
    source.location = position
    source.rotation_euler = (-source.location).to_track_quat('-Z', 'Y').to_euler()


def main(folder, config, output):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    settings = json.loads(config.read_text(encoding='utf-8'))
    metadata = json.loads((folder / 'metadata.json').read_text(encoding='utf-8'))
    meshes = metadata['meshes']
    minimum = [min(mesh['stats']['min'][axis] for mesh in meshes) for axis in range(3)]
    maximum = [max(mesh['stats']['max'][axis] for mesh in meshes) for axis in range(3)]
    center = [(low + high) / 2 for low, high in zip(minimum, maximum)]
    size = max(high - low for low, high in zip(minimum, maximum))
    if not math.isfinite(size) or size <= 0:
        raise ValueError('Model bounds do not define a renderable scene.')
    for number, mesh in enumerate(meshes):
        add_component(folder, number, mesh, center, size, settings)

    scene = bpy.context.scene
    camera = add_camera(scene, settings, center, size)
    floor_z = (minimum[2] - center[2]) / size - .004
    if camera.location.z > floor_z:
        bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, floor_z))
        bpy.context.object.data.materials.append(material('Matte backdrop', [.075, .088, .103], 0, .62))

    scene.world = bpy.data.worlds.new('Studio environment')
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes.get('Background')
    background.inputs['Color'].default_value = (.49, .49, .49, 1)
    background.inputs['Strength'].default_value = .40
    area_light('Large key', (-2.5, -3, 4), 470, 3.6, (1, 1, 1))
    area_light('Soft fill', (3.6, -1, 2), 265, 3.1, (1, 1, 1))
    area_light('Rim', (.5, 3, 3.2), 570, 2.8, (1, 1, 1))
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = settings['samples']
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 6
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    main(*(Path(argument) for argument in sys.argv[sys.argv.index('--') + 1:]))
