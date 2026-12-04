"""Validate the joint definitions stored alongside a mech Step geometry recipe."""
from math import hypot, isfinite
import re

from native_jobs import JobError


def joints_of(operations):
    return [item for item in operations if item.get('op') == 'joint']


def geometry_of(operations):
    return [item for item in operations if item.get('op') not in ('joint', 'motion-reference', 'drawing')]


def validate_joints(operations, objects):
    joints = joints_of(operations)
    solids = {item['id'] for item in objects if item['kind'] == 'solid' and item.get('visible', True)}
    parents = {}
    references = {}
    keys = {'op', 'id', 'kind', 'parent', 'origin', 'axis', 'min', 'max'}

    def number(value):
        return type(value) in (int, float) and abs(value) <= 1e15 and isfinite(value)

    def vector(value):
        return type(value) is list and len(value) == 3 and all(map(number, value))

    for item in operations:
        if item.get('op') != 'motion-reference':
            continue
        if (
            item.keys() != {'op', 'id', 'kind', 'name', 'origin', 'axis'}
            or type(item['id']) is not str or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', item['id'])
            or item['id'] in references or item['kind'] not in ('axis', 'fulcrum')
            or type(item['name']) is not str or not item['name'].strip() or len(item['name']) > 80
            or not vector(item['origin']) or not vector(item['axis'])
            or (item['kind'] == 'axis' and hypot(*item['axis']) < 1e-9)
        ):
            raise JobError(422, 'Enter a unique, named motion reference with valid coordinates and direction.')
        references[item['id']] = item

    for joint in joints:
        if not keys <= joint.keys() or joint.keys() - keys - {'reference', 'startStop', 'endStop'} or joint['kind'] not in ('revolute', 'prismatic'):
            raise JobError(422, 'A joint requires a hinge or slider, two references, an axis and limits.')
        child, parent = joint['id'], joint['parent']
        if (
            type(child) is not str or child not in solids or
            (parent is not None and (type(parent) is not str or parent not in solids))
        ):
            raise JobError(422, 'Joint references must point to visible solid bodies.')
        if child in parents:
            raise JobError(422, 'Each moving body accepts one incoming joint.')
        reference_id = joint.get('reference')
        if reference_id is not None and (type(reference_id) is not str or reference_id not in references):
            raise JobError(422, 'The joint uses a missing axis or fulcrum.')
        reference = references.get(reference_id)
        direction = reference['axis'] if reference and reference['kind'] == 'axis' else joint['axis']
        if not vector(joint['origin']) or not vector(joint['axis']) or hypot(*direction) < 1e-9:
            raise JobError(422, 'Enter a finite joint origin and a nonzero axis.')
        lo, hi = joint['min'], joint['max']
        bound = 360 if joint['kind'] == 'revolute' else 1e6
        if not number(lo) or not number(hi) or not -bound <= lo <= 0 <= hi <= bound or lo == hi:
            raise JobError(422, f'Joint limits must bracket zero, allow travel and stay within ±{bound:g}.')
        start, end = joint.get('startStop'), joint.get('endStop')
        start = lo if start is None else start
        end = hi if end is None else end
        if not number(start) or not number(end) or not lo <= start <= 0 <= end <= hi or start == end:
            raise JobError(422, 'End stops must leave travel around zero and stay within the joint limits.')
        parents[child] = parent

    for child in parents:
        seen = set()
        while child in parents:
            if child in seen:
                raise JobError(422, 'Joint chain would create a closed loop.')
            seen.add(child)
            child = parents[child]
