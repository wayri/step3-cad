import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const {parseKicadPcb, buildPcbSceneParts, parseGithubPcbUrl, fetchGithubKicadPcb} = await import('./kicad-pcb-browser.mjs');

const SAMPLE_PCB = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (gr_rect (start 0 0) (end 80 50) (layer "Edge.Cuts"))
  (footprint "Package_QFP:TQFP-64" (layer "F.Cu") (at 40 25 0) (uuid "u1-uuid")
    (property "Reference" "U1")
    (property "Value" "RP2040")
    (pad "1" smd rect (at -5 -5) (size 2 2))
    (pad "2" smd rect (at 5 5) (size 2 2)))
  (footprint "Connector_USB:USB_C" (layer "F.Cu") (at 5 25 90) (uuid "j1-uuid")
    (property "Reference" "J1")
    (property "Value" "USB-C")
    (pad "1" smd rect (at -4 -3) (size 1.5 1.5))
    (pad "2" smd rect (at 4 3) (size 1.5 1.5)))
  (footprint "Resistor_SMD:R_0603" (layer "B.Cu") (at 20 10 0) (uuid "r1-dnp")
    (property "Reference" "R1")
    (property "Value" "10k")
    (attr smd dnp)
    (pad "1" smd rect (at -1 0) (size 1 1))
    (pad "2" smd rect (at 1 0) (size 1 1)))
  (footprint "MountingHole:M3" (layer "F.Cu") (at 5 5 0) (uuid "h1-uuid")
    (property "Reference" "H1")
    (property "Value" "M3")
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2)))
)`;

test('parseKicadPcb extracts outline, thickness, drills, footprints and DNP flags', () => {
  const board = parseKicadPcb(SAMPLE_PCB, 'demo.kicad_pcb');
  assert.equal(board.thickness, 1.6);
  assert.equal(board.outlines.length, 1);
  assert.equal(board.outlines[0].outer.length, 4);
  assert.equal(board.components.length, 4);
  assert.equal(board.drills.length, 1);
  assert.equal(board.components.find(c => c.ref === 'R1').dnp, true);
  assert.equal(board.components.find(c => c.ref === 'U1').side, 'top');
});

test('buildPcbSceneParts generates 3D substrate and component solids', () => {
  const board = parseKicadPcb(SAMPLE_PCB, 'demo.kicad_pcb');
  const parts = buildPcbSceneParts(board, { solderMask: 'blue', includeDnp: false });
  // Substrate + U1 + J1 (R1 is DNP, H1 is mounting hole)
  assert.equal(parts.length, 3);
  assert.equal(parts[0].ecadRole, 'substrate');
  assert.ok(parts[0].stats.triangles > 0);
  assert.equal(parts[1].ecadUuid, 'u1-uuid');
  assert.equal(parts[2].ecadUuid, 'j1-uuid');
});

test('parseGithubPcbUrl supports repo, blob, and raw URLs', () => {
  assert.deepEqual(
    parseGithubPcbUrl('https://github.com/fixture-owner/pcb-fixture'),
    { owner: 'fixture-owner', repo: 'pcb-fixture', ref: '', boardPath: '' }
  );
  assert.deepEqual(
    parseGithubPcbUrl('https://github.com/fixture-owner/pcb-fixture/blob/main/hw/pcb-fixture.kicad_pcb'),
    { owner: 'fixture-owner', repo: 'pcb-fixture', ref: 'main', boardPath: 'hw/pcb-fixture.kicad_pcb' }
  );
  assert.deepEqual(
    parseGithubPcbUrl('https://raw.githubusercontent.com/fixture-owner/pcb-fixture/abc1234/pcb-fixture.kicad_pcb'),
    { owner: 'fixture-owner', repo: 'pcb-fixture', ref: 'abc1234', boardPath: 'pcb-fixture.kicad_pcb' }
  );
});

test('fetchGithubKicadPcb discovers board, pins commit SHA, and parses PCB', async () => {
  const mockFetch = async url => {
    if (url.endsWith('/repos/fixture-owner/pcb-fixture')) return { ok: true, json: async () => ({ default_branch: 'main' }) };
    if (url.includes('/commits/main')) return { ok: true, json: async () => ({ sha: 'deadbeef1234567890abcdef1234567890abcdef' }) };
    if (url.includes('/git/trees/')) return { ok: true, json: async () => ({ tree: [{ type: 'blob', path: 'pcb-fixture.kicad_pcb' }] }) };
    if (url.includes('raw.githubusercontent.com') && url.endsWith('/pcb-fixture.kicad_pcb')) return { ok: true, text: async () => SAMPLE_PCB };
    return { ok: false, status: 404 };
  };
  const result = await fetchGithubKicadPcb('https://github.com/fixture-owner/pcb-fixture', { fetchImpl: mockFetch });
  assert.equal(result.commitSha, 'deadbeef1234567890abcdef1234567890abcdef');
  assert.equal(result.boardPath, 'pcb-fixture.kicad_pcb');
  assert.equal(result.board.components.length, 4);
});
