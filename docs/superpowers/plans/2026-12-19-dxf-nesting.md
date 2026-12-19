# DXF Nesting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a NEST tab to the plasma screen that imports Fusion 360 DXF parts, lays them out on a virtual sheet by hand or with true-shape auto-arrange, and produces interpreter-verified G-code. It can preview that G-code with playback, send it to the machine, and save and reopen layouts on the Pi.

**Architecture:**
- **Browser:** all geometry runs in the laptop's browser, in `src/features/nest/`: DXF parsing, kerf offsets, nesting in a Web Worker pool, cut planning, G-code and verification.
- **Backend:** gains only small, existing-pattern commands:
  - nesting settings in the prefs file;
  - layout file storage;
  - send (write `.ngc` and open it);
  - torch on/off events in the toolpath preview, so the browser can verify the program against LinuxCNC's own interpreter.
- **UI:** the screen is layout B: a big sheet, a floating part toolbar, and a right-hand column.

**Tech Stack:**
- React 18, TypeScript 4.5, zustand, Vite 5 workers, vitest/jsdom.
- New frontend dependencies: `dxf-parser@1.1.2` and `clipper-lib@6.4.2`.
- Python backend (pydantic command handlers, pytest).

**Spec:** `docs/superpowers/specs/2026-12-19-dxf-nesting-design.md`. Read it before any task. Its "Cutting rules" and "Calls made while writing this" sections are binding.

## Global Constraints

- **Pi dependencies:** no new runtime dependencies on the Pi. Python changes use only the standard library and what `backend/` already imports.
- **Frontend dependencies:** `dxf-parser` and `clipper-lib` only, pinned to exact versions (`"dxf-parser": "1.1.2"`, `"clipper-lib": "6.4.2"`).
- **TypeScript 4.5 syntax:** no `satisfies`, no `accessor`, no `const` type parameters.
- **Units:** all layout geometry is mm, in **sheet coordinates**: origin at the sheet's bottom-left, X right, Y up (machine Y increases away from the operator).
- **G-code dialect, verbatim:**
  - preamble line `G21 G40 G49 G80 G90 G92.1 G94 G97 G64 P0.05`;
  - feed line `F#<_hal[plasmac.cut-feed-rate]>`;
  - torch on `M3 $0 S1`, torch off `M5 $0`;
  - end with `M2`;
  - **never emit `M190`**;
  - all cut moves are `G0`/`G1` with coordinates printed to 3 decimals.
- **Kerf:** compensated in the browser by offsetting each closed contour by `kerf/2` toward its scrap side. Never emit `G41`/`G42`/`G41.1`/`G42.1`.
- **Defaults and limits:**

  | Setting | Default | Range |
  |---|---|---|
  | Sheet | 1200 × 1200 mm | 50–5000 mm |
  | Grid spacing | 100 mm | 10–1000 mm |
  | Origin corner | `bottom-left` | `bottom-left` \| `bottom-right` \| `top-left` \| `top-right` |
  | Part gap | 5 mm | 0.5–50 mm |
  | Lead-in length | 4 mm | 0.5–25 mm |
  | Auto-arrange time limit | 60 s | 5–600 s |
  | Allow parts inside holes | on | — |

- **Fixed values:**
  - manual rotation step: 5°;
  - minimum lead-in: `max(kerf, 1.0)` mm;
  - arc flattening chord error: 0.01 mm;
  - contour chaining tolerance: 0.01 mm;
  - verification tolerance: 0.05 mm;
  - clipper integer scale: 1000 (1 unit = 1 µm).
- **Origin corner only moves the zero point; it never mirrors.** Output coordinate = sheet coordinate − chosen corner's sheet coordinate.
- **Copy:** English and German strings for every new UI label. Add them to `src/locales/{en,de}/plasma.json`. Don't run prettier on existing files.
- **Commits:** subject-only conventional prefix, with **no `Co-Authored-By` or tool-attribution line**. Commit locally on branch `feat/nest`. Do not push or tag.

## Review Focus

1. **Fusion splines whose endpoints miss each other by microns.** They must chain into closed contours within 0.01 mm, not be refused as open. Test: `importDxf chains endpoints within tolerance` (Task 2).
2. **Rotation direction and sign.** A part rotated +90° on screen (counter-clockwise, Y up) must appear rotated the same way in the G-code, not mirrored. Test: `gcode for a rotated rectangle matches the rotated outline` (Task 7).
3. **A non-default origin corner.** With `top-right`, every output coordinate is ≤ 0 and the shape is not mirrored. Test: `top-right origin shifts without mirroring` (Task 7).
4. **No material selected, or kerf ≤ 0.** Send must refuse with a message, never generate with a guessed kerf. Test: `validateLayout refuses without a material` (Task 5).
5. **Sending while a program is running, or onto an existing file.** The backend refuses `program_running`, and asks before overwriting with `file_exists`. Tests: `test_nest_send_refuses_while_running` and `test_nest_send_needs_overwrite` (Task 11).

---

## File structure

```
src/features/nest/
  types.ts                 shared types (Pt, Contour, PartDef, Instance, NestSettings, CutPlan, …)
  dxf/importDxf.ts         DXF text -> contours, units, chaining, errors
  geometry/clipper.ts      clipper-lib wrappers (scale, offset, union, area, minkowski, pointIn)
  geometry/transform.ts    rotate/translate/bounds
  geometry/classify.ts     containment tree, depth, roles, single-outer check
  layout/nestStore.ts      zustand store for the open layout
  layout/validate.ts       validity gate
  layout/layoutFile.ts     serialize / parse saved layouts (v1)
  nesting/place.ts         candidate generation + exact feasibility + bottom-left choice
  nesting/search.ts        time-boxed search over order/rotation (pure, testable)
  nesting/nest.worker.ts   worker entry wrapping search.ts
  nesting/runNest.ts       worker pool, progress, stop, in-thread fallback
  toolpath/plan.ts         cut tree, order, kerf offset, lead-ins -> CutPlan
  toolpath/gcode.ts        CutPlan -> G-code text
  toolpath/verify.ts       interpreted toolpath vs CutPlan
  preview/timeline.ts      interpreted toolpath -> timed playback model
src/components/nest/
  NestSheetCanvas.tsx      sheet, grid, origin dot, parts, drag/select
  NestPartToolbar.tsx      floating duplicate/rotate/lock/delete
  NestSidePanel.tsx        right column (import, list, pierce, arrange, save/open, send)
  NestPreview.tsx          ToolpathCanvas + play/pause + time slider
src/screens/PlasmaNestScreen.tsx
src/hooks/useNestCommands.ts   backend calls for settings/layouts/send
backend/plasma/nest_files.py   layout + ngc storage rules
backend/plasma/parameters.py   [NESTING] read/write (modify)
backend/plasma/config_service.py, backend/handlers/plasma.py, backend/main.py (modify)
backend/plasma/toolpath.py     torch events (modify)
```

Tests live next to existing ones: `src/features/nest/**/__tests__/*.test.ts`, `src/components/__tests__/PlasmaNest*.test.tsx`, `backend/tests/test_plasma_nest*.py`.

Fixtures go in `src/features/nest/__fixtures__/`, hand-written, small DXF text files:
- `plate.dxf`: 200×100 rectangle with an R10 corner arc;
- `flange.dxf`: Ø150 circle with a Ø80 hole and 4 × Ø10 holes;
- `washer.dxf`: Ø60 circle with a Ø20 hole;
- `slot.dxf`: plate with an obround slot made of 2 lines + 2 arcs;
- `text.dxf`: plate with an "A" outline (outer + counter) as LWPOLYLINEs;
- `line.dxf`: one open LINE.

Before Task 2 is called done, replace `text.dxf` with a real Fusion 360 export if the user supplies one.

---

### Task 1: Types, dependencies and geometry primitives

**Files:**
- Modify: `package.json`, `package-lock.json` (add the two dependencies)
- Create: `src/features/nest/types.ts`, `src/features/nest/geometry/clipper.ts`, `src/features/nest/geometry/transform.ts`
- Create: `src/types/clipper-lib.d.ts` (minimal ambient types for what `clipper.ts` uses)
- Test: `src/features/nest/geometry/__tests__/clipper.test.ts`, `transform.test.ts`

**Interfaces (Produces):**
```ts
// types.ts
export type Pt = { x: number; y: number };
export type Contour = { pts: Pt[]; closed: boolean };            // closed: last pt != first pt (implicit close)
export type PierceMode = 'inside' | 'outside' | 'line';
export type ContourRole = 'outline' | 'hole' | 'open';
export type ClassifiedContour = Contour & { depth: number; role: ContourRole; defaultPierce: PierceMode };
export type PartDef = { id: string; name: string; contours: ClassifiedContour[];  // part-local mm, outer bbox min at (0,0)
  pierce: PierceMode | null;                     // per-part override; null = per-contour defaults
  contourPierce: Record<number, PierceMode> };   // index into contours
export type Instance = { id: string; partId: string; x: number; y: number; rot: number; locked: boolean }; // rot degrees CCW about part bbox centre
export type OriginCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
export type NestSettings = { sheetWidth: number; sheetHeight: number; gridSpacing: number; originCorner: OriginCorner;
  partGap: number; leadIn: number; timeLimitS: number; partInPart: boolean };
export const DEFAULT_NEST_SETTINGS: NestSettings; // values from Global Constraints
// geometry/clipper.ts  (all inputs/outputs in mm; scaling internal)
export const CLIPPER_SCALE = 1000;
export function offsetPolygon(pts: Pt[], delta: number): Pt[][];   // +delta grows, -delta shrinks; round joins, arc tolerance 0.01mm
export function polygonArea(pts: Pt[]): number;                    // signed, CCW positive
export function unionPolygons(polys: Pt[][]): Pt[][];
export function intersectionArea(a: Pt[][], b: Pt[][]): number;
export function minkowskiSum(pattern: Pt[], path: Pt[], closed: boolean): Pt[][];
export function pointInPolygon(p: Pt, poly: Pt[]): -1 | 0 | 1;     // -1 on edge, 0 out, 1 in
// geometry/transform.ts
export function rotatePts(pts: Pt[], deg: number, about: Pt): Pt[]; // CCW positive (Y up)
export function translatePts(pts: Pt[], dx: number, dy: number): Pt[];
export function bounds(pts: Pt[]): { minX: number; minY: number; maxX: number; maxY: number };
```

- [ ] **Step 1: Install the dependencies.** Run `npm install --save-exact dxf-parser@1.1.2 clipper-lib@6.4.2` (under Node 22: `export PATH=~/.nvm/versions/node/v22.12.0/bin:$PATH`).
- [ ] **Step 2: Write the failing tests.**
  - `offsetPolygon grows a 10x10 square by 1mm to area ≈ 144 - (4 - π)` (round joins, tolerance 0.01).
  - `polygonArea is positive for CCW`.
  - `intersectionArea of disjoint squares is 0`.
  - `pointInPolygon reports edge as -1`.
  - `rotatePts +90 maps (1,0) to (0,1) about origin`.
- [ ] **Step 3: Run** `npx vitest run src/features/nest/geometry`. Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** the signatures above. Clipper paths are `{X,Y}` integers: multiply by `CLIPPER_SCALE` and round, divide on the way out.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: nest geometry primitives`.

---

### Task 2: DXF import

**Files:**
- Create: `src/features/nest/dxf/importDxf.ts`, fixtures under `src/features/nest/__fixtures__/`
- Test: `src/features/nest/dxf/__tests__/importDxf.test.ts`

**Interfaces:**
- Consumes: `Pt`, `Contour` (Task 1).
- Produces:
```ts
export type DxfImportResult =
  | { ok: true; contours: Contour[]; warnings: string[] }
  | { ok: false; error: string };            // human-readable, names the entity/units found
export function importDxf(text: string): DxfImportResult;
```

Rules (from spec call 7):
- **Entities:** handle `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE` (with bulges), `POLYLINE`, `SPLINE` (sample by de Boor or the parser's control/fit points until chord error ≤ 0.01 mm), `ELLIPSE`, and `INSERT` (expanded with its transform).
- **Units:** `$INSUNITS` 1 (inch) scales ×25.4. 4 (mm) or 0/missing means mm. Any other value is refused.
- **Refused:** `TEXT`/`MTEXT`/`DIMENSION`/`HATCH`/other entities are refused with `"DXF contains TEXT entities; export text as geometry"` and similar. Never silently dropped.
- **Chaining:** chain segments end-to-start within 0.01 mm into contours. A chain whose ends meet within 0.01 mm is `closed: true`, with the duplicate end point removed.
- **Output:** contours are normalised so the overall bbox min is (0,0).

- [ ] **Step 1: Write the failing tests:**
  - `importDxf reads plate.dxf as one closed contour with bbox 200x100`
  - `importDxf converts inch units` (inline DXF with `$INSUNITS 1`, a 1×1 square gives bbox 25.4)
  - `importDxf chains endpoints within tolerance` (two arcs whose ends miss by 0.005 mm give 1 closed contour)
  - `importDxf flattens a circle within 0.01mm chord error` (every vertex at radius r ± 0.01)
  - `importDxf refuses TEXT entities` (`ok:false`, error mentions `TEXT`)
  - `importDxf keeps an open LINE open` (line.dxf gives 1 contour, `closed:false`)
- [ ] **Step 2: Run** `npx vitest run src/features/nest/dxf`. Expected: FAIL.
- [ ] **Step 3: Implement** `importDxf` using `dxf-parser`'s `parseSync`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest DXF import`.

---

### Task 3: Contour classification

**Files:**
- Create: `src/features/nest/geometry/classify.ts`
- Test: `src/features/nest/geometry/__tests__/classify.test.ts`

**Interfaces:**
- Consumes: `Contour`, `ClassifiedContour`, `pointInPolygon`, `polygonArea` (Task 1).
- Produces:
```ts
export type ClassifyResult = { ok: true; contours: ClassifiedContour[] } | { ok: false; error: string };
export function classifyContours(contours: Contour[]): ClassifyResult;
export function buildPartDef(name: string, contours: Contour[]): { ok: true; part: PartDef } | { ok: false; error: string };
```

Rules:
- **Depth:** the number of closed contours that strictly contain the contour (test one vertex).
- **Roles and default pierce:**
  - closed, even depth: `outline`, default pierce `outside`;
  - closed, odd depth: `hole`, default pierce `inside`;
  - open: `open`, default pierce `line`.
- **Single outer:** exactly one depth-0 closed contour, else `"DXF has 2 outer profiles; one part per file"`. An open contour outside the outer profile is refused too.
- **Orientation:** closed contours are stored CCW for outlines and CW for holes.

- [ ] **Step 1: Write the failing tests:**
  - `flange: outer depth 0 outline, 5 holes depth 1`
  - `text A: letter outline depth 1 hole, counter depth 2 outline`
  - `two outers refused`
  - `outline stored CCW, hole stored CW`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest contour classification`.

---

### Task 4: Layout store and layout file

**Files:**
- Create: `src/features/nest/layout/nestStore.ts`, `src/features/nest/layout/layoutFile.ts`
- Test: `src/features/nest/layout/__tests__/nestStore.test.ts`, `layoutFile.test.ts`

**Interfaces:**
- Consumes: `PartDef`, `Instance`, `NestSettings`, `rotatePts`, `bounds`.
- Produces:
```ts
// nestStore.ts (standalone zustand store; not in useAppStore)
export type NestState = { name: string; parts: PartDef[]; instances: Instance[]; selectedId: string | null;
  addPart(part: PartDef): string;                 // adds part + one instance placed at first free spot (x=y=partGap) ; returns instance id
  duplicate(instanceId: string): string;          // new instance offset +partGap+bboxWidth in X
  rotate(instanceId: string, deltaDeg: number): void;   // snaps to multiples of 5 for manual use
  setRotation(instanceId: string, deg: number): void;   // any value (auto-arrange)
  move(instanceId: string, x: number, y: number): void;
  toggleLock(instanceId: string): void; remove(instanceId: string): void; select(id: string | null): void;
  setPartPierce(partId: string, mode: PierceMode | null): void;
  setContourPierce(partId: string, index: number, mode: PierceMode | null): void;
  applyArrangement(placements: { id: string; x: number; y: number; rot: number }[]): void;
  load(file: NestLayoutFileV1): void; reset(): void };
export const useNestStore: UseBoundStore<StoreApi<NestState>>;
export function instanceOutline(part: PartDef, inst: Instance): Pt[][]; // all contours in sheet coords
// layoutFile.ts
export type NestLayoutFileV1 = { version: 1; name: string; settings: NestSettings; parts: PartDef[]; instances: Instance[] };
export function serializeLayout(state: Pick<NestState, 'name' | 'parts' | 'instances'>, settings: NestSettings): string; // JSON
export function parseLayout(text: string): { ok: true; file: NestLayoutFileV1 } | { ok: false; error: string };
```
`Instance.x/y` is the sheet position of the part's bbox-min corner **before** rotation. Rotation is about the part bbox centre.

- [ ] **Step 1: Write the failing tests:**
  - `rotate snaps to 5° steps` (rotate by 7 gives rot 5)
  - `duplicate creates a new instance of the same part`
  - `removing the last instance keeps the part definition until reset`
  - `serializeLayout/parseLayout round-trip is lossless`
  - `parseLayout refuses version 2`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest layout store and file format`.

---

### Task 5: Cut plan (order, kerf, lead-ins) and validity gate

**Files:**
- Create: `src/features/nest/toolpath/plan.ts`, `src/features/nest/layout/validate.ts`
- Test: `src/features/nest/toolpath/__tests__/plan.test.ts`, `src/features/nest/layout/__tests__/validate.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 4 (`instanceOutline`, `offsetPolygon`, `pointInPolygon`, `intersectionArea`).
- Produces:
```ts
// plan.ts
export type Cut = { instanceId: string; contourIndex: number; pierce: Pt; path: Pt[]; leadInLength: number; shortened: boolean }; // path starts at end of lead-in, closed paths repeat first pt at end
export type CutPlan = { cuts: Cut[]; kerf: number; problems: PlanProblem[] };
export type PlanProblem = { instanceId: string; contourIndex: number | null; message: string };
export function buildCutPlan(parts: PartDef[], instances: Instance[], settings: NestSettings, kerf: number): CutPlan;
// validate.ts
export type Material = { number: number; name: string; kerfWidth: number } | null;
export type Validation = { ok: boolean; problems: PlanProblem[] };
export function validateLayout(parts: PartDef[], instances: Instance[], settings: NestSettings, material: Material): Validation;
```

Rules (spec "Cutting rules" and calls 1, 3, 5):
- **Effective pierce mode** for a contour: `contourPierce[i] ?? part.pierce ?? defaultPierce`.
- **Kerf offset:** closed contour with pierce `outside` offsets by +kerf/2, outward of the contour; `inside` offsets by −kerf/2. Open contours, and closed contours forced to `line`, are cut on the drawn line with no offset.
- **Direction:** outlines are cut clockwise, holes counter-clockwise (the clean edge stays on the part). Open contours run in drawn order.
- **Start point:** the midpoint of the longest edge of the offset path.
- **Lead-in:** straight, perpendicular from the start point into the scrap side, nominal `settings.leadIn`.
  - If the pierce point is not strictly inside the scrap region, halve toward the minimum `max(kerf, 1.0)` until it fits, and set `shortened: true`. The scrap region is the hole's interior for `inside`; for `outside` it is outside the part and ≥ kerf/2 from every other instance's offset outline.
  - If even the minimum doesn't fit, add a `PlanProblem` "lead-in does not fit".
  - `line` mode: the pierce point is the path's first point, with `leadInLength 0`.
- **Order:**
  - Build a tree: a contour's children are the contours directly inside it.
  - With part-in-part, an instance whose outline lies inside another instance's hole is a child of that hole.
  - Emit in post-order: children before parent.
  - Siblings and roots are ordered by nearest-neighbour from the previous cut's end, starting at the origin corner.
- **Validation** (`validateLayout` returns every problem; `ok` only when there are none):
  - material is null, or `kerfWidth <= 0`: "select a material on the MATERIAL tab";
  - an instance outline is not inside the sheet inset by `partGap`;
  - two instances closer than `partGap`, unless one sits inside the other's hole, where the hole's gap rule applies;
  - a hole or slot narrower than kerf (its −kerf/2 offset is empty);
  - every `buildCutPlan` problem.

- [ ] **Step 1: Write the failing tests:**
  - `plate outline is offset outward by kerf/2` (bbox grows by kerf on each axis, ±0.01)
  - `flange cuts every hole before the outline`
  - `washer placed in flange hole is cut before that hole`
  - `outline runs clockwise, hole counter-clockwise`
  - `lead-in shortens to fit a 6mm hole` (leadIn 4, kerf 1.5: `shortened:true`, length ≥ 1.5, pierce inside hole)
  - `lead-in that cannot fit is a problem` (hole Ø2, kerf 1.5)
  - `open line pierces on the line`
  - `validateLayout refuses without a material`
  - `validateLayout flags overlap and off-sheet`
  - `validateLayout flags a slot narrower than kerf`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest cut planning and validation`.

---

### Task 6: Torch events in the toolpath preview (backend)

**Files:**
- Modify: `backend/plasma/toolpath.py` (the `SegmentCanon` built by `_segment_canon_class`)
- Modify: `src/store/types.ts:672-690` (`PlasmaToolpathSegment` gains `torch?: boolean`; `PlasmaToolpath` gains `pierces?: { line: number; at: number[] }[]`)
- Test: `backend/tests/test_plasma_toolpath.py`

**Interfaces (Produces):**
- Each segment gets `"torch": bool`, true while `M3` is active. A segment breaks whenever torch state changes.
- The payload gains `"pierces": [{"line": int, "at": [x, y, z]}]`: the position when each `M3` starts.
- The change is additive; existing consumers ignore it.

- [ ] **Step 1: Write the failing tests**, following the existing canon tests in `backend/tests/test_plasma_toolpath.py`:
  - `test_canon_marks_torch_on_segments`: calling `start_spindle_clockwise`, then feeds, then `stop_spindle_turning` gives a segment with `torch: True` and the rapids after it `False`.
  - `test_canon_records_pierce_position`.
- [ ] **Step 2: Run** `venv/bin/pytest backend/tests/test_plasma_toolpath.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `start_spindle_clockwise`, `start_spindle_counterclockwise` and `stop_spindle_turning` methods to the canon. They must be real methods, not the `__getattr__` no-op. `M3 $0` reaches them with a spindle argument; accept `*args`.
- [ ] **Step 4: Run.** Expected: PASS. Also run `venv/bin/pytest backend/tests -q`; nothing else breaks.
- [ ] **Step 5: Commit** `feat: toolpath preview reports torch on/off`.

---

### Task 7: G-code generation

**Files:**
- Create: `src/features/nest/toolpath/gcode.ts`
- Test: `src/features/nest/toolpath/__tests__/gcode.test.ts`

**Interfaces:**
- Consumes: `CutPlan` (Task 5), `NestSettings`, `Material` (Task 5).
- Produces:
```ts
export function originOffset(settings: NestSettings): Pt;   // sheet coords of the chosen corner
export function generateGcode(plan: CutPlan, settings: NestSettings, material: NonNullable<Material>, layoutName: string): string;
```

Output, line by line:
```
(plasmaweb nest: <layoutName>)
(material <number> <name> kerf <kerf to 3dp> mm, origin <originCorner>)
G21 G40 G49 G80 G90 G92.1 G94 G97 G64 P0.05
F#<_hal[plasmac.cut-feed-rate]>
```
Then for each cut:
```
G0 X<pierce.x> Y<pierce.y>
M3 $0 S1
G1 X.. Y..        (one line per path point, starting with the end of the lead-in)
M5 $0
```
It ends with `G0 X0 Y0` and then `M2`. Coordinates are sheet coordinates minus `originOffset`, printed with 3 decimals. The lead-in is the first `G1` move (pierce point to `path[0]`), so the generator adds nothing for it.

- [ ] **Step 1: Write the failing tests:**
  - `gcode never contains M190 or G41`
  - `gcode starts with the preamble and ends with M2`
  - `one M3/M5 pair per cut`
  - `gcode for a rotated rectangle matches the rotated outline`: 100×20 rotated +90 at sheet (50,50); its feed coordinates' bbox is 20 wide × 100 tall (+kerf).
  - `top-right origin shifts without mirroring`: every X,Y ≤ 0, and the first cut's turn direction matches bottom-left output.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest G-code generation`.

---

### Task 8: Verification against the interpreter, and the playback timeline

**Files:**
- Create: `src/features/nest/toolpath/verify.ts`, `src/features/nest/preview/timeline.ts`
- Test: `src/features/nest/toolpath/__tests__/verify.test.ts`, `src/features/nest/preview/__tests__/timeline.test.ts`

**Interfaces:**
- Consumes: `CutPlan`, `originOffset`, `PlasmaToolpath` (extended in Task 6).
- Produces:
```ts
export type VerifyResult = { ok: true } | { ok: false; reasons: string[] };
export function verifyToolpath(plan: CutPlan, settings: NestSettings, interpreted: PlasmaToolpath): VerifyResult;
export type Timeline = { totalS: number; at(t: number): { x: number; y: number; torch: boolean; cutIndex: number | null } };
export function buildTimeline(tp: PlasmaToolpath, opts: { rapidMmPerS: number; cutMmPerMin: number; pierceDelayS: number; probeS: number }): Timeline;
```

Verification algorithm (tolerance 0.05 mm, in output coordinates):
1. Group interpreted `torch: true` feed segments into cuts, split at each pierce. The cut count must equal `plan.cuts.length`, else the reason is "program has N cuts, layout has M".
2. For cut *i*: the interpreted pierce `at[0..1]` is within 0.05 mm of the plan's pierce minus the origin offset.
3. Every interpreted point lies within 0.05 mm of the plan path polyline, and every plan vertex lies within 0.05 mm of the interpreted polyline (two-way check). Report the cut index on failure.
4. `truncated: true` fails: "preview truncated; job too large to verify".

Timeline rules:
- rapids move at `rapidMmPerS`; torch-on feeds at `cutMmPerMin / 60`;
- each pierce adds `pierceDelayS + probeS`, with the torch dot held at the pierce;
- `probeS` defaults to 3 s (a constant in `timeline.ts`);
- `at(t)` clamps to [0, totalS].

- [ ] **Step 1: Write the failing tests:**
  - `verify passes for a toolpath built from the plan itself`
  - `verify fails when a cut is missing`
  - `verify fails when a pierce moved by 0.1mm`
  - `verify fails when one point deviates 0.1mm`
  - `timeline total = rapid + cut + pierce time` (hand-computed square)
  - `timeline holds position during pierce`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest program verification and playback timeline`.

---

### Task 9: Placement and the time-boxed search

**Files:**
- Create: `src/features/nest/nesting/place.ts`, `src/features/nest/nesting/search.ts`
- Test: `src/features/nest/nesting/__tests__/place.test.ts`, `search.test.ts`

**Interfaces:**
- Consumes: Task 1 (clipper wrappers), Task 4 (`instanceOutline`, `Instance`, `PartDef`).
- Produces:
```ts
// place.ts
export type NestItem = { id: string; part: PartDef; locked: boolean; x: number; y: number; rot: number };
export type Placement = { id: string; x: number; y: number; rot: number };
export function placeSequence(items: NestItem[], order: string[], rotations: Record<string, number>, settings: NestSettings): { placements: Placement[]; unplaced: string[]; score: number };
// search.ts
export type SearchProgress = { best: { placements: Placement[]; unplaced: string[]; score: number }; iterations: number; elapsedMs: number };
export function runSearch(items: NestItem[], settings: NestSettings, opts: { seed: number; deadlineMs: number; now: () => number; onImprove: (p: SearchProgress) => void; shouldStop: () => boolean }): SearchProgress;
```

**Placement** (`placeSequence`):
- Locked items are fixed obstacles. Unlocked items are placed one by one in `order` at their rotation.
- Each part is dilated by `partGap/2`. The sheet is inset by `partGap/2`.
- **Candidates:** vertices of `minkowskiSum(reflected dilated part, boundary, closed)` for each boundary: the sheet rectangle, every placed outline, and, if `partInPart`, every placed hole shrunk by `partGap/2`.
- **Feasible:** the dilated part at the candidate has `intersectionArea` 0 with every placed dilated outline, lies inside the inset sheet, and, if inside a placed instance's outline, lies wholly inside one of its holes.
- **Choice:** the candidate minimising the bbox area of all placed parts; ties go to lower y, then lower x.
- **Score:** `unplaced.length * 1e12 + bboxArea`.

**Search** (`runSearch`):
- A seeded genetic search over (order, rotation):
  - Phase 1: rotations multiples of 90°.
  - Phase 2: rotations multiples of 5°.
  - Phase 3: while time remains, ±1° perturbations of the best.
- Population 10, tournament selection, order crossover, mutation swaps order or changes one rotation.
- Initial order is by descending area.
- Stops at `deadlineMs` or `shouldStop()`. Deterministic for a given seed and `now`.

- [ ] **Step 1: Write the failing tests:**
  - `placeSequence places two plates without overlap and inside the sheet`
  - `placeSequence respects partGap` (min distance between outlines ≥ gap − 0.01)
  - `washer goes inside the flange hole when partInPart` (washer bbox inside flange's Ø80 hole)
  - `washer stays outside when partInPart is false`
  - `locked part is not moved`
  - `too many parts reports unplaced`
  - `runSearch never returns a worse score than the initial order`
  - `runSearch stops at the deadline` (fake `now`)
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nest true-shape placement and search`.

---

### Task 10: Worker pool

**Files:**
- Create: `src/features/nest/nesting/nest.worker.ts`, `src/features/nest/nesting/runNest.ts`
- Test: `src/features/nest/nesting/__tests__/runNest.test.ts`

**Interfaces:**
- Consumes: `runSearch`, `NestItem`, `SearchProgress` (Task 9).
- Produces:
```ts
export type NestRun = { stop(): void; done: Promise<SearchProgress> };
export function startNest(items: NestItem[], settings: NestSettings, onProgress: (p: SearchProgress) => void): NestRun;
```
- **Workers:** `max(1, navigator.hardwareConcurrency - 1)`, created with `new Worker(new URL('./nest.worker.ts', import.meta.url), { type: 'module' })`.
- **Seeds and deadline:** each worker gets seed `i+1` and deadline `settings.timeLimitS * 1000`.
- **Progress:** `onProgress` fires with the global best on every improvement.
- **Stopping:** `stop()` terminates the workers and resolves `done` with the best so far.
- **Fallback:** if `typeof Worker === 'undefined'` (jsdom), run `runSearch` in-thread on one seed.

- [ ] **Step 1: Write the failing tests** (in jsdom, which exercises the fallback):
  - `startNest resolves with a placement for two plates`
  - `stop resolves done early with the best so far`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Verify the worker build.** Run `npm run build`. Expected: `dist/assets/nest.worker-*.js` emitted with no build error.
- [ ] **Step 6: Commit** `feat: nest worker pool`.

---

### Task 11: Backend: nesting settings, layout storage, send

**Files:**
- Modify: `backend/plasma/parameters.py` (`[NESTING]` section next to `GUI_OPTIONS`, around line 698)
- Modify: `backend/plasma/config_service.py` (`nesting()`, `save_nesting(values)`; `parameters_payload()` gains `"nesting"`)
- Create: `backend/plasma/nest_files.py`
- Modify: `backend/handlers/plasma.py`, `backend/main.py` (register next to `save_torch_pulse_time`, line 306)
- Modify: `src/store/types.ts` (`PlasmaParameters.nesting?: NestSettings`)
- Test: `backend/tests/test_plasma_nest.py`

**Interfaces (Produces):**

Prefs `[NESTING]` keys:
- `Sheet width`, `Sheet height`, `Grid spacing`, `Origin corner`, `Part gap`, `Lead in`, `Time limit`, `Parts in holes`.
- `read_nesting(path) -> dict` (camelCase keys matching `NestSettings`; missing or invalid values fall back to the defaults).
- `write_nesting(path, values) -> dict` (raises `ValueError` outside the Global Constraints ranges).

`nest_files.py`:
- `nest_dir(prefixes) -> str`: `<first writable program prefix>/nest`, created on demand. If none is writable, `NestFileError("no_program_directory")`.
- Layout names are sanitised to `[A-Za-z0-9 _.-]`, max 64 characters; anything else gives `invalid_name`.
- `save_layout(prefixes, name, content, overwrite) -> path`: `<nest_dir>/<name>.nest.json`; `file_exists` unless `overwrite`.
- `list_layouts(prefixes) -> [{name, modified}]`.
- `read_layout(prefixes, name) -> str`.
- `ngc_path(prefixes, name) -> str`: `<first writable program prefix>/<name>.ngc`.

Commands (category `plasma`), following the `save_torch_pulse_time` handler pattern:

| Action | Params | Result |
|---|---|---|
| `save_nesting_settings` | `{values: {...}}` | `{"nesting": {...}}`, then `_broadcast_config(parameters=True)` |
| `nest_save_layout` | `{name, content, overwrite: bool}` | `{path}` |
| `nest_list_layouts` | `{}` | `{layouts: [...]}` |
| `nest_read_layout` | `{name}` | `{name, content}` |
| `nest_send` | `{name, gcode, overwrite: bool}` | `{path, loaded: true}` |

`nest_send`:
- Refuses `program_running` when the interpreter is not idle (same check the gateway uses for program state).
- Refuses `file_exists` when the `.ngc` exists and `overwrite` is false.
- Otherwise writes atomically (temp file + `os.replace`, as `_program_write_sync` does), then `ctx.gateway.program_open(path)`.

- [ ] **Step 1: Write the failing tests:**
  - `test_read_nesting_defaults` (empty prefs give spec defaults)
  - `test_write_nesting_rejects_out_of_range`
  - `test_save_layout_needs_overwrite`
  - `test_layout_name_sanitised`
  - `test_nest_send_refuses_while_running`
  - `test_nest_send_needs_overwrite`
  - `test_nest_send_writes_and_opens` (fake gateway, as in `test_plasma_single_cut.py`)
- [ ] **Step 2: Run** `venv/bin/pytest backend/tests/test_plasma_nest.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and then `venv/bin/pytest backend/tests -q`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: backend nesting settings, layouts and send`.

---

### Task 12: Nesting settings on the PARAMETERS tab

**Files:**
- Modify: `src/screens/PlasmaParametersScreen.tsx` (new `<section data-e2e="plasma-parameters-group-nesting">` after the gui section, own draft `nestDraft` in `dirtyKeys`, saved in the existing SAVE handler next to `saveTorchPulseTime` around line 241)
- Create: `src/hooks/useNestCommands.ts`
- Modify: `src/locales/{en,de}/plasma.json` (`parameters.group.nesting` plus one label per setting)
- Test: `src/components/__tests__/PlasmaParametersScreen.test.tsx` (add cases)

**Interfaces:**
- Consumes: Task 11 commands.
- Produces:
```ts
export function useNestCommands(): {
  saveSettings(values: NestSettings): string | null;           // commandId
  saveLayout(name: string, content: string, overwrite: boolean): string | null;
  listLayouts(): string | null; readLayout(name: string): string | null;
  send(name: string, gcode: string, overwrite: boolean): string | null;
  toolpathFromGcode(gcode: string): string | null;             // re-export of usePlasmaCommands
};
export function useNestSettings(): NestSettings;  // plasmaParameters?.nesting ?? DEFAULT_NEST_SETTINGS
```
- Origin corner is a select with four options. Allow parts inside holes is a toggle. The numeric fields use `TouchNumericPickerField` with the Global Constraints ranges.

- [ ] **Step 1: Write the failing tests:**
  - `nesting section shows defaults when prefs have none`
  - `saving sends plasma.save_nesting_settings with edited sheet width`
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/PlasmaParametersScreen.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: nesting settings on the parameters tab`.

---

### Task 13: NEST screen, layout mode

**Files:**
- Create: `src/screens/PlasmaNestScreen.tsx`, `src/components/nest/NestSheetCanvas.tsx`, `NestPartToolbar.tsx`, `NestSidePanel.tsx`
- Modify: `src/screens/PlasmaScreen.tsx:9` (`TABS` gains `'nest'` after `'conversational'`, plus the route line)
- Modify: `src/locales/{en,de}/plasma.json` (`tabs.nest`: "Nest" / "Nesten", plus the `nest.*` labels)
- Test: `src/components/__tests__/PlasmaNestScreen.test.tsx`

**Interfaces:**
- Consumes: Tasks 2–5, 10, 12.
- Produces: `export function PlasmaNestScreen(): JSX.Element`, root `data-e2e="plasma-nest"`.

Behaviour:
- **NestSheetCanvas** (Canvas2D, Y up, fit-to-container):
  - sheet rectangle, with grid lines every `gridSpacing` from the sheet origin;
  - red origin dot at `originCorner`;
  - instances drawn with all contours; the selected one in the theme highlight;
  - instances with a validation problem in red;
  - drag moves the selected unlocked instance (pointer events);
  - tap selects.
- **NestPartToolbar:** floats next to the selected instance.
  - Buttons: duplicate, rotate −5°, rotate +5°, lock toggle, delete.
  - `data-e2e`: `nest-duplicate`, `nest-rotate-ccw`, `nest-rotate-cw`, `nest-lock`, `nest-delete`.
  - Rotate +5° is counter-clockwise; the icons show it.
- **NestSidePanel, top to bottom:**
  1. Import DXF (`<input type=file accept=".dxf" multiple>`, `data-e2e="nest-import"`). Import errors are shown inline with the file name.
  2. Part list with copy counts. Clicking selects.
  3. Selected part's pierce segmented control (inside / outside / on the line / default). Per-contour override opens a small list of contours with their role and mode.
  4. Rotation readout.
  5. Auto-arrange button (`nest-auto-arrange`): while running, shows elapsed / limit and a Stop button, and applies the best layout on every improvement.
  6. Save / Open (`nest-save`, `nest-open`; the open dialog lists `nest_list_layouts`). A `file_exists` answer prompts before resending with overwrite.
  7. Send to program (`nest-send`, primary): disabled while `validateLayout` is not ok, with the problems listed underneath.

- [ ] **Step 1: Write the failing tests:**
  - `NEST tab is listed after CONVERSATIONAL`
  - `importing plate.dxf adds one part to the list`
  - `importing a DXF with TEXT shows the error and adds nothing`
  - `duplicate and rotate update the selected instance`
  - `send is disabled and lists problems when no material is selected`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: NEST screen layout mode`.

---

### Task 14: Preview with playback, and the send flow

**Files:**
- Create: `src/components/nest/NestPreview.tsx`
- Modify: `src/screens/PlasmaNestScreen.tsx` (Layout / Preview switch, `data-e2e="nest-mode-layout"` / `nest-mode-preview`), `NestSidePanel.tsx` (send flow)
- Test: `src/components/__tests__/PlasmaNestPreview.test.tsx`

**Interfaces:**
- Consumes: `generateGcode`, `verifyToolpath`, `buildTimeline`, `ToolpathCanvas` (props `{toolpath, torch}`), `useNestCommands`.

**Flow.** Entering Preview, or pressing Send:
1. `validateLayout`; stop if not ok.
2. `buildCutPlan`, then `generateGcode`.
3. `toolpathFromGcode`. Wait for the result with `usePendingWsCommandResult`.
4. `verifyToolpath`. On failure, show the reasons and keep Send disabled.

Send then calls `send(name, gcode, false)`:
- `file_exists`: confirm, then resend with `overwrite=true`.
- `program_running`: show the message.
- Success: `setProgramEditor({ content: gcode, filePath: result.path })`, so the Program page shows the job.

**NestPreview:**
- `ToolpathCanvas` with the interpreted toolpath and `torch = timeline.at(t)`;
- a play/pause button (`nest-play`);
- a range slider 0..totalS (`nest-time`);
- `mm:ss / mm:ss` and the estimated total job time.
- Playback advances `t` with `requestAnimationFrame` at real time ×1, and pauses at the end.
- Timing inputs:
  - rapid = `iniRuntimeConfig.max_linear_velocity` (machine units/s, converted with `plasmaParameters.unitsPerMm`);
  - cut = `plasmaPins.plasmac['cut-feed-rate']`;
  - pierce delay = the selected material's `pierceDelay`.

- [ ] **Step 1: Write the failing tests:**
  - `preview shows verification failure and keeps send disabled` (mock a toolpath result missing a cut)
  - `play advances the slider and moves the torch dot`
  - `send with file_exists asks before overwriting`
  - `successful send loads the program into the editor store`
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: NEST preview playback and send`.

---

### Task 15: End-to-end check on the dev VM

**Files:** none new. This is a verification task.

- [ ] **Step 1:** Run the full suites:
  - `npx vitest run` (all pass);
  - `venv/bin/pytest backend/tests -q` (all pass);
  - type check `npx -y -p typescript@5.6.3 tsc --noEmit -p tsconfig.json`, with no new errors in `src/features/nest` or `src/components/nest`.
- [ ] **Step 2:** Build, and deploy `dist/` and `backend/` to the VM following `docs/dev-vm.md`. The backend change needs a LinuxCNC restart: ask the user to restart it, and don't restart it yourself.
- [ ] **Step 3:** With headless Playwright at 1280×800, on the plasma NEST tab:
  1. import `flange.dxf` and 3× `washer.dxf`;
  2. auto-arrange for 10 s;
  3. confirm at least one washer lands in the flange hole;
  4. open Preview;
  5. confirm verification passes;
  6. play to the end.

  Screenshot each stage into `.playwright-mcp/`.
- [ ] **Step 4:** Send to program on the VM. Confirm the Program page shows the job and the PREVIEW tab draws it.
- [ ] **Step 5:** Commit any fixes found (`fix: …`). Report to the user, including the screenshots and that real Fusion DXFs still need trying on the table, with Torch enable off for a dry run first.
