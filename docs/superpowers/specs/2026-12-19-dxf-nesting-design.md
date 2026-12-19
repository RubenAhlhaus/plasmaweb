# DXF nesting: design

A new **NEST** tab on the plasma page. You import DXF parts and lay them out on a virtual sheet, by hand or with auto-arrange. The tab then turns the layout into G-code for the table.

## Why

The table is commissioned and cutting. Today every job needs G-code from somewhere else, or hand-written programs such as the circle, hexagon and letter Z done during commissioning. Parts are drawn in Fusion 360. The operator wants to go from a Fusion DXF to a cut sheet inside plasmaweb, using steel efficiently.

**The overriding concern is G-code correctness, because material is expensive.** A layout that looks right but cuts wrong is the worst outcome. When a design choice trades convenience against certainty that the cut matches the screen, certainty wins.

## Who uses it, and how

- plasmaweb runs on a headless Raspberry Pi 4 next to the table. It is always used **from a laptop browser over the network**. No display is connected to the Pi.
- Laptops are much faster than the Pi. **All heavy work runs in the laptop's browser:** DXF parsing, nesting and G-code generation. The Pi only stores files and runs the program.
- A typical DXF comes from Fusion 360. It holds **one part**: an outer profile with holes, slots and/or text inside it. Text is expected to arrive as outlines (splines or polylines), not TEXT entities. Verify this against a real Fusion export early.
- Units are mm. The machine is metric (LinuxCNC 2.9, plasmac, QtPlasmaC-style config, material file `Plasma_material.cfg`).

## Goals

1. **Import DXF.** One part per file; several files can be imported. A file can be imported more than once.
2. **Virtual sheet.** Size comes from settings; the default is 1200 × 1200 mm.
3. **Grid lines** on the sheet every 100 mm, adjustable in settings.
4. **Parts on the sheet:**
   - Drag to move.
   - Duplicate.
   - Rotate in 5° steps, both directions.
   - Delete.
   - Lock in place: a locked part is never moved by auto-arrange.
5. **Auto-arrange** places all unlocked parts to minimise wasted material:
   - **True-shape nesting**, not bounding boxes.
   - **Part-in-part:** a small part may be placed in the scrap of a larger part's hole, such as a washer inside a flange's cut-out.
   - May use finer rotations than 5° when time allows. Start coarse and refine the best candidates; drop the refinement if it makes the search too slow.
   - Runs in the background, using the laptop's cores via Web Workers.
   - Stops by itself after a **time limit** from settings, default 60 s (the operator expects 30 s to a minute to be enough).
   - Shows progress and keeps the best layout found so far.
   - Can be stopped early.
   - Must not freeze the page.
6. **Torch origin.** The origin corner comes from settings (default bottom left) and is shown on the sheet as a marker.
   - The G-code puts X0 Y0 at that corner of the sheet.
   - The operator jogs the torch to that corner of the physical sheet, zeroes X and Y, and runs the program.
7. **Pierce location**, per part, with per-contour override: **inside**, **outside** or **on the line**. The pierce crater and lead-in always belong in scrap, never on a finished edge. Defaults applied at import:
   - the outer profile pierces **outside** and leads in from scrap outside the part;
   - closed contours inside the part (holes, slots, text) pierce **inside**, in the scrap that falls out;
   - open contours (single-line cuts, slits) pierce **on the line** and cut along it.

   The per-part setting overrides these, for example forcing a whole part on the line. A single contour can also be overridden.
8. **Output.** **Send to program** does both:
   - loads the job into plasmaweb's program, ready for Cycle start;
   - saves the `.ngc` file on the Pi in the machine's program directory (`[DISPLAY] PROGRAM_PREFIX`).
9. **Program preview with playback.** Shows the generated program the way the machine will run it:
   - a red dot for the torch position;
   - **play/pause** and a **time slider** to scrub through the job;
   - rapids drawn differently from cuts;
   - pierce points marked as the torch reaches them;
   - an estimated total job time.

   It plays back the interpreter-checked path (see "Check against the real interpreter"), not the layout editor's own idea of the path, so what plays is what the machine will do. Timing uses the material's cut feed rate and the machine's rapid velocity. Pierce delays and probing add time and are estimated.
10. **Save and open layouts.** Layouts are saved on the Pi, so any laptop can reopen and change them. A saved layout keeps:
   - the parts and their source geometry;
   - copies and positions;
   - rotations;
   - locks;
   - pierce settings;
   - the sheet settings used.

## Cutting rules (correctness)

- **Kerf compensation** so finished parts come out at drawn size. Use the kerf width of the material currently selected on the MATERIAL tab. During commissioning an uncompensated 80 mm disc came out about 85 mm, so this matters.
- **Cut order:**
  - Within a part, every inner contour (holes, slots, text) is cut before the outer profile, so the part doesn't drop or shift before its holes are finished.
  - With part-in-part, a part placed inside a host's hole is cut completely, inner contours then outline, **before** that hole is cut. Then the host's hole, then the host's outline.
  - Nesting depth is not limited to one level.
- **Lead-in length** comes from settings. The lead-in for an inner contour must fit inside that contour's scrap. When a hole is too small for it, **shorten the lead-in automatically, down to a sensible minimum** (the operator's decision). Only when even the minimum can't fit does the validity gate refuse that contour. A nested part's lead-in must fit within the host hole's scrap and must not cross another part.
- **Part gap:** the minimum gap between parts, and between parts and the sheet edge, comes from settings. The default is about 5 mm, roughly 2× kerf plus margin.
- **Cut speed, heights and kerf** come from the selected material, the way plasmaweb works today. The material selection is made on the MATERIAL tab, not in the program.
- **Do not emit `M190`.** QtPlasmaC's material M-code is not installed on this Pi (no `USER_M_PATH`), and a program containing it fails to load with "Unknown m code used: M190". Feed comes from `#<_hal[plasmac.cut-feed-rate]>` and torch on/off from `M3 $0 S1` / `M5 $0`. Both were proven on this machine during commissioning.
- **Validity gate.** Send to program refuses, and says why, when:
  - any part is off the sheet or overlaps another part, or violates the part gap;
  - a lead-in can't fit;
  - a contour couldn't be closed or classified;
  - the DXF contains something the importer didn't understand and dropped.

  Offending parts are highlighted red on the sheet.
- **Check against the real interpreter.** Before handing over, run the generated program through LinuxCNC's own interpreter via the backend's existing toolpath preview, `backend/plasma/toolpath.py`. That uses the same parser as the machine. Show that result to the operator next to the layout, so what they confirm is what the machine will do, not just what the layout editor drew. A load or parse error from LinuxCNC blocks sending.

## Screen (layout B, chosen by the operator)

- **Tab:** NEST, alongside MAIN, PREVIEW, CONVERSATIONAL, MATERIAL, PARAMETERS and LOG on the plasma page.
- **Sheet:** takes most of the width, with grid lines and the origin marker in the chosen corner. Parts are drawn with their holes; invalid parts are red.
- **Selected part:** a small floating toolbar beside it with duplicate, rotate −5°, rotate +5°, lock and delete.
- **Right-hand column, top to bottom:**
  1. **Import DXF**
  2. **Part list**, with copy counts; selecting there selects on the sheet
  3. **Selected part settings:**
     - pierce, as an inside / outside / on-the-line segmented control;
     - rotation;
     - access to per-contour pierce overrides
  4. **Auto-arrange**, with progress and stop while running
  5. **Save / Open layout**
  6. **Send to program**, the primary action
- **Preview:** a Layout / Preview switch over the sheet area. Preview replaces the editable sheet with the program playback: red-dot torch, play/pause and the time slider underneath. Send to program stays available from Preview.
- Matches the existing plasma screens' look: dark theme, yellow highlight, the QtPlasmaC theme colours plasmaweb already applies.

## Settings

A **Nesting** section on the plasma PARAMETERS tab, saved the way the other parameters are:
- sheet width and height (default 1200 × 1200 mm);
- grid spacing (default 100 mm);
- origin corner (default bottom left);
- part gap (default about 5 mm);
- lead-in length;
- auto-arrange time limit (default 60 s);
- allow parts inside holes (default on).

## Calls made while writing this (check these)

These answer a reviewer's questions; the operator has not confirmed them.

1. **Kerf is compensated in the browser** by offsetting the toolpath, not with `G41.1`/`G42.1`. The program then holds the exact path the torch takes, so the interpreter's output can be compared to it directly. The kerf width used and the material it came from are written as a comment in the program header. If the operator changes material afterwards, the job must be re-sent.
2. **The interpreter check is a gate plus a comparison**, not just a parse:
   - Extend `backend/plasma/toolpath.py` to report torch on/off with the path.
   - The browser checks that the interpreted cut paths match its intended paths within a small tolerance, and that pierce points and cut order match the plan.
   - The preview numbers the cuts and marks each pierce.
   - Any mismatch blocks sending.
3. **Part gap is measured between drawn outlines,** which is what the operator sees. The gate also requires the cut paths, after kerf offset, to keep clear of each other. A hole or slot narrower than the kerf is refused and highlighted.
4. **G-code follows QtPlasmaC's conversational output** (the `plasmac` shape modules used by the CONVERSATIONAL tab and `single_cut.py`):
   - pierce height, pierce delay, cut height and THC come from plasmac's material pins at run time, not from the program;
   - true arcs are emitted as `G2`/`G3`;
   - no `M190`.
5. **Classifying contours by nesting depth:**
   - even depth (outer profile, islands such as the counter of an A) cuts as an outline;
   - odd depth (holes, letters, slots) cuts as a hole;
   - each contour's inner contours are cut before it.

   "On the line" for a closed contour only happens by explicit override, and the part is marked to show it.
6. **Origin corner only moves the zero point and never mirrors.** Machine Y increases away from the operator. For a corner other than bottom left, coordinates go negative.
7. **DXF scope:**
   - `$INSUNITS` inches are converted to mm; a unitless file is treated as mm.
   - `INSERT` blocks are expanded.
   - `TEXT`/`MTEXT` entities, more than one outer profile, and unclosable contours are refused with a message saying what was found. Silently dropping geometry is an anti-goal.
8. **Files:**
   - The `.ngc` is named after the layout.
   - Overwriting asks first.
   - Overwriting or reloading while a program is running is refused.
   - Loading uses the existing program-open path.
   - Layouts: last save wins, with an overwrite prompt.

## Non-goals

- More than one part per DXF file. Multi-part files can come later.
- Multiple sheets, or a remnant/offcut library.
- Material selection per part or per layout. The job uses the material selected on the MATERIAL tab.
- Common-line cutting, bridges or tabs, micro-joints.
- DXF export, or editing part geometry.
- Running any of the heavy processing on the Pi.

## Anti-goals

- G-code that differs from what the screen shows: wrong scale, wrong origin, mirrored, wrong cut side, wrong order, or a pierce on a finished edge.
- Silently dropping or approximating DXF geometry without telling the operator.
- Auto-arrange that freezes the browser or never finishes.

## How it gets made (decided)

- **Where the work runs:** nesting runs in the laptop browser in Web Workers. DXF parsing and G-code generation also run in the browser. The backend only does what it already does well:
  - writing and loading program files;
  - storing layout files on the Pi;
  - checking the program with LinuxCNC's interpreter.
- **Builds on the existing frontend:** React, TypeScript, Vite, the zustand store, the WebSocket command envelope (`createCommandEnvelope`), and the plasma tab structure in `src/screens/PlasmaScreen.tsx`.

## Left to the builder

- **Libraries.** Choose the DXF parser and the polygon/offset library, for example a Clipper port for kerf offsets and gap checks. Choose the nesting approach, such as no-fit-polygon placement with a genetic or annealing search, in the style of SVGnest/Deepnest. No new runtime dependencies on the Pi.
- **Geometry conversion:**
  - turning arcs, bulges, splines and ellipses into polylines, at a tolerance that keeps the cut accurate;
  - emitting arcs (G2/G3) where the source has true arcs, or segments otherwise.
- **Lead-in shape and pierce placement.** Choose the lead-in shape (straight or arc) and where on each contour the pierce goes, within the cutting rules above.
- **Kerf-compensation method.** Either offset the toolpath in the browser, or use `G41.1`/`G42.1` with the material kerf. Whichever is chosen, the interpreter check must confirm the result.
- **Backend command names and the layout file format.** The saved layout must be self-contained, so it can be reopened without the original DXF files.
- **Where `.ngc` and layout files are saved,** within the machine's program directory.
- **Test strategy.** Golden-file tests from real Fusion DXFs are expected: a plain plate, a part with holes and slots, a part with text outlines, and a single open line.
