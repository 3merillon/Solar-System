# Flight rendering, 30 November 2026

![Browser captures of Lake Geneva, a cloud deck, Saturn, forest undergrowth, a layered rock, and a street-corner building](images/flight-rendering-2026-11-30.jpg)

The Lake Geneva capture uses recorded terrain and imagery. The street-corner fixture uses the production footprint renderer with a controlled source. The Saturn map uses NASA/ESA Hubble OPAL observations. Earth imagery credits include ©swisstopo (including Planet material for the largest lakes) and EOxCloudless by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024). [EOxCloudless](https://cloudless.eox.at/) · [Full imagery, terrain and mission credits and terms](../THIRD-PARTY-NOTICES.md)

## Rendering decisions

| Area | Change | How to see or measure it |
| --- | --- | --- |
| Clouds | Filter each noise band against the current ray footprint. Near and far views use the same effective resolution where they meet. Tall cumulus has finer crests and density-dependent fill light. Cloud shadows and the orbital cloud map share the density profile. Giant atmospheres also skip unresolved octaves. | Fly from the Clouds bookmark out to Orbit. The orbit, horizon and stability fixtures cover both resolution settings, backlighting and camera roll. |
| Terrain and sunlight | Elliptical stones and filtered material normals give bare ground relief at low altitude. A short screen-space trace uses the existing position and normal textures to add contact to direct sunlight on nearby ground and scenery. It fades over 64–160 m and respects foliage, cloud occlusion and the existing sunlight map. | Toggle **Contact shadows** at the Forest or Rocky bookmark. Medium, High and Ultra enable it by default. |
| Vegetation and rocks | Bark flutes follow branches. Leaf and fern texture gradients now survive the transition into the distant tree images. Rock strata affect surface normals as well as colour. Wind remains attached to vegetation. Ground cover dispatches only the occupied windows on each cube face. | Fly through Forest with wind enabled. In the fixture, 12,054 ground-cover instances fit the budget, including 1,296 bushes and 6,756 ferns. A 25,255-pixel rock stayed exactly stationary under maximum wind. |
| Buildings | Pack one draw reference per quad. Fit windows and storeys to their source wall and filter coverage at distance. Brick courses, metal panels, glass and pitched-roof tiles have separate materials. Near the wall, reveals, sills and entrance details gain depth cues. | Compare a street corner with the same footprint at a distance. The reference buffer falls from 18 MiB to 1.25 MiB. |
| Frame submission | Keep Rust/WASM scene and GPU ownership in the render worker and WGSL shading on the GPU. A separate backpressured worker decodes maps and sky faces. It transfers one upload at a time. Submission skips packet copies and trail construction when the frame queue is full and sends cached statistics only when they refresh. | Load the Solar System with its local data pack. The map-stream fixture checks 23 observed maps and the 906-star catalogue. A package without the pack still loads the bundled Saturn map. |
| Planet maps and flight | Generate map mip levels in linear light on the GPU and track available map layers with a bit mask. This removes roughly 80 MiB of placeholder writes and per-texel CPU filtering. Screen culling skips invisible bodies' rotation and lighting calculations after eclipse geometry is evaluated. | A black and white checker reduces to sRGB 188. All 96 flight packets and their markers matched the original build across 16 bodies, three epochs and two aspect ratios. |
| Water | Share the camera water level from the chart, avoid optics for dry pixels and drive shore, foam and wave work from GPU-written dispatch sizes. A flat or newly disabled cache is handled explicitly. | Five near-water and seven interface cases cover waves, shorelines, underwater views, a 4,096 m rebase and both parities of the foam buffer. |

Screen-space contact follows the technique in the sibling Planets renderer (commits `603a19d65` and `9e95a2bf3`). It adds no separate full-screen pass or render target. Its reach is limited to visible depth, and mapped sun shadows continue to supply larger-scale occlusion. In the controlled forest and rocky views, enabling contact dimmed 4,592 and 4,253 pixels respectively. Geometry stayed identical and switching it off restored the image exactly.

Scenery support now reads the existing four-byte occupancy stamp first and skips empty slots. Within an unstitched interior grid cell, only two terrain triangles can support the object. The full search still handles grid-line ties and patch boundaries. In 824,464 float32 queries through all 16 stitching masks, the selected vertices and their interpolation weights matched exactly.

The relief solver stops when its next sample rounds or clamps to the same point. Terrain noise skips wavelengths whose pixel filter is already zero while retaining the ridge mean. For atmospheric ray segments entirely in daylight or darkness, the renderer accumulates the same midpoint densities and evaluates RGB transmission once. Twilight keeps the full per-sample illumination integral. Across 50,000 generated Earth-atmosphere segments, the largest linear RGB difference was 0.0000018.

The real flight path still uses the existing ephemerides, coordinate frames, observed imagery and surface sources. Individual windows, rock grains, trees and the cloud field are procedural. Dense cloud interiors remain diffuse and some sampling bands are visible at grazing angles. Across 13 descent heights the horizon edge error was 2.46 display codes against a supersampled view, compared with 2.39 before the change. Both values meet the fixture's limit of four codes. Changing the inactive far grid formerly shifted orbital transmission by up to 0.477. The new difference is zero on both High and Minimal.

## Flight timings

Windows Edge with WebGPU on a GeForce RTX 3080, driver 621.40. The initial rendering pass compared commit `e96f6c5`, WASM `9ab02d55`, with WASM `e015c8d6`. These are whole-frame GPU spans from separate, sequential browser runs. Each 1080p High route used TAA, 220 warmup frames, 150 timed frames and a fixed camera translation of 50 m/s. The 95th percentile captures the slower end of the route. The measurements exclude display scanout.

| 1920 × 1080 route | Original median | Updated median | Original 95th | Updated 95th |
| --- | ---: | ---: | ---: | ---: |
| Forest | 22.95 ms | 22.88 ms | 25.80 ms | 25.64 ms |
| Rocky | 23.37 ms | 23.39 ms | 26.05 ms | 26.64 ms |
| Cloud deck | 21.75 ms | 19.59 ms | 23.05 ms | 20.62 ms |
| Orbit | 10.53 ms | 9.00 ms | 11.43 ms | 9.85 ms |

At 960 × 540 High with TAA disabled, the forest median fell from 14.17 to 13.52 ms, the cloud-deck median from 12.18 to 10.74 ms, and the in-cloud median from 12.70 to 11.79 ms. At 1080p the forest and rocky medians are essentially flat. The added near-field shading spends much of the work saved elsewhere. The rocky 95th percentile increased by 0.59 ms. Sustained 60 fps at 1080p High in dense scenery remains an open target.

The forest's reported GPU allocation fell by 16.75 MiB. Its main terrain raster took 4.37 ms at the median, opaque shading 2.93 ms and atmosphere/reconstruction 2.66 ms in the delivery build.

**Measured Earth.** A separate test used the normal flight loop, two frames in flight, TAA enabled, and the same recorded Swiss terrain and imagery on each build. Over a 15-second run at Lavaux on Lake Geneva, hover improved from 35.97 to 33.66 ms median GPU time and from 41.52 to 38.74 ms at the 95th percentile. Low flight improved from 32.09 to 28.62 ms median and from 41.79 to 38.19 ms at the 95th percentile. These figures exclude the first two seconds. Both flights streamed real pages during sampling, so they complement the fixed-step procedural tests. Use `tools/Trace-Flight.mjs --tiles REPLAY_URL --scenes earth-hover,earth-low --seconds 15 --quality high --patch '{taa:true}'` with each snapshot's `--base`.

In the matched 960 × 540 Medium Saturn flight, median render-worker CPU time on frames reporting map arrivals after the first layer fell from 24.4 to 2.3 ms. The 95th percentile fell from 28.6 to 2.6 ms across 22 arrivals on each build. The original reported all 23 maps after 905 ms and the updated build after 845 ms from the start of sampling. The timer starts after engine readiness, and the local pack is on disk. This measures the render-thread stalls during upload, with browser startup and public network latency outside the measurement. The loader also prioritizes the active body's observed map when the flight moves.

To isolate the final performance changes from the intentional material changes, the interim visual build and the delivery build flew five matched 960 × 540 paths. Their position, normal, water and cloud buffers agreed exactly. Of 2,592,000 display pixels, 295 changed by one code value.

## Reproducing the checks

Build with `npm run build`. For the static deployment check, this pass used `node tools/Package-Explorer.mjs web/pkg evidence/local/flight-render-package` into a clean output directory. Use `tools/Snapshot-To.mjs` to freeze each web tree and `tools/Measure-Integrated.mjs` to drive the same camera through both versions. A packed snapshot needs a local bake for observed maps. The procedural timing routes run without it.

```powershell
node tools/Measure-Integrated.mjs --baseline PATH_TO_ORIGINAL --candidate PATH_TO_UPDATED --output evidence/local/flight-comparison --starting-commit e96f6c5 --rounds 1 --width 1920 --height 1080 --views forest,rocky,clouds,orbit --modes moving --frames 150 --warmup 220 --baseline-query '&quality=high&taa=1' --candidate-query '&quality=high&taa=1'
```

The focused scripts are `Test-Cloud-Horizon.mjs`, `Test-Cloud-Orbit-Limit.mjs`, `Test-Cloud-Stability.mjs`, `Test-Contact-Shadows.mjs`, `Test-Explorer-Water-Interface.mjs`, `Test-Body-Map-Mips.mjs` and `Test-Space-Assets.mjs`, all in `tools/`. The Rust workspace and native shader checks run with `tools/Check.ps1`.

## Street-level rendering

**Sunlight on grass and brush.** The contact pass reads the current frame's visible plant silhouettes and searches toward the sun, using a longer near-field trace for thin blades and shrub leaves. It fades with viewing distance and at the viewport edge. The **Contact shadows** setting controls this lighting. `Test-Cover-Shadows.mjs` compares the illuminated ground with the setting on and off and reverses the sun. The fixture disables all shadow-map casters.

The same screen-space samples can hit a solid pebble or rock. Stones use a tighter distance tolerance than leaves, with a maximum local contact reach of 65 cm. Each pebble writes its front surface and an estimate of its thickness along the camera ray into the existing geometry buffer. This fills the shadow where a ray passes through the stone behind its visible face. Grain drawn into the ground material has no independent depth. `Test-Pebble-Shadows.mjs` checks the terrain beside a six-stone cluster with two sun directions and repeats the measurement after removing the cluster.

**Buildings.** Brick and dressed stone use staggered masonry joints, timber has horizontal boards and grain, metal has ribs and sheet seams, and cast concrete has formwork joints. Stucco and curtain glass have their own finishes. Mapped materials and colours take precedence. Buildings with missing tags get a stable choice based on identity, use and height. Regular footprints can carry gabled, hipped, pyramidal, single-slope or segmented dome roofs. Eaves and ridge heights fit inside the source's total height. Footprints with courtyards, clipped edges or unsuitable geometry retain a flat cap. The triangular gable ends carry the wall finish above the uppermost storey.

**Windows.** Coated-glass reflectance increases at grazing angles. Panes sample visible terrain and scenery and trace nearby buildings up to 112 m, including buildings behind the camera. Reflected roofs share the primary renderer's panel geometry, paint and surface finish. Flat caps respect footprint rings, including courtyard openings, and a nearer wall can hide a roof. Off-camera façades use a simplified wall finish and window bays. Measured ground and sky supply the background.

`Test-Window-Roofs.mjs` changes a roof's paint behind the viewer and compares the responding glass pixels with the roof seen directly from a mirrored camera. `Test-Window-Reflections.mjs` moves and recolours a neighbouring wall. `Test-Building-Roofs.mjs` and `Test-Building-Facades.mjs` exercise the primary roof and façade materials.

![A red gabled building seen directly, the previous window reflection with the roof missing, and the corrected reflection](images/window-roof-reflection.jpg)

Across nine test scenes, 90,135 of 90,136 interior glass samples responded to the roof's paint as the mirrored view predicted. The colour test also detected 40 changes in 1,563,915 samples outside the reference silhouette. All 166,131 samples of opaque window framing retained their original linear shading. In the old build, painting a flat or gabled roof changed none of the expected interior glass samples.

**Wall relief and colour.** At street distance the material shader intersects the viewing ray with the bevelled profiles of mortar joints, timber laps, metal ribs and concrete seams. It samples colour and lighting at that intersection. Relief blends away as the grooves become smaller than a pixel and fades out by 26 m. Untagged brick ranges from deep red and brown to pale buff. Tagged wall and roof paint accepts hex colours and the CSS named colours found in the source tiles.

The example block on Potrero Hill uses OpenStreetMap footprints and source heights from OpenFreeMap. Missing finishes and roof profiles are inferred. The controlled façade views use the same paint to make the texture and window spacing easy to compare. [San Francisco block](images/terrain-followup-san-francisco.jpg) · [Façade finishes](images/terrain-followup-facades.jpg) · [Brick colours](images/terrain-followup-bricks.jpg) · [Roof forms](images/terrain-followup-roofs.jpg)

**Water occlusion.** A refining elevation tile can temporarily place the coarse terrain mesh below the true shoreline or above the lakebed. The water pass tests disputed rays against mapped shore distances and measured terrain, and the coast reconstruction preserves dry foreground terrain. `Test-Water-Ridge.mjs` exercises a distant coastal ridge and an inland lake while the camera moves and finer pages arrive. The test counts hidden water and checks visible water along the bank and in the open channel.

In the inland fixture, the previous build leaked 2,400–2,600 water pixels per settled temporal antialiasing sample. The corrected pass leaked zero over the full eight-sample cycle. At the last camera position, the renderer preserved all 2,550 expected open-water pixels and 600 near-bank pixels. In the steep-roof fixture, both plaster and curtain-wall façades had zero window or trim pixels across 12,382 sampled pixels above their eaves.

In a stationary 800 × 450 street view, the brick façade filled about 70% of the frame. Its whole-frame GPU median changed from 2.70 to 2.80 ms with relief and reflected glazing, over 120 measured frames per build on the RTX 3080. The 95th percentile was 3.20 ms before and 3.16 ms after. This fixture isolates façades and disables atmospheric clouds, water, ground cover and shadows.

On the same RTX 3080, the 1080p High forest flight changed from 23.25 to 23.99 ms at the median and from 25.10 to 26.08 ms at the 95th percentile. The rocky flight changed from 23.69 to 25.48 ms at the median and from 26.41 to 28.83 ms at the 95th percentile. Those measurements compare the previous flight build `e015c8d6` with the finished street and contact build `07bfdbc6`, using 220 warmup frames and 150 measured frames per route.

## Final optimization pass

Grass, brush, trees and rocks now find their supporting vertices through the active terrain draw's patch and vertex tables. The lookup carries the same edge-stitching mask as the index buffer and switches banks with the mesh. Buried bases and pebble contact therefore follow the displayed terrain as it changes level of detail. The median cost of scenery culling and ground support fell from 2.17 to 0.62 ms in the forest and from 2.06 to 0.63 ms on the rocky route.

The sunlight pass rejects coplanar samples and samples that cannot deepen an existing shadow. The composite pass skips cloud reconstruction when both the foreground ray and the neighbouring cloud samples are too short to reach the cloud layer. Flight uses the existing quality presets and sampling budgets.

Five 800 × 450 High stills produced identical position, normal, opaque coverage and cloud buffers in both builds. Of the 1.8 million displayed pixels, one ground pixel in the rocky scene changed by 12 levels on a 0–255 scale. The positions of all 2,931 drawn scenery objects matched, and independent triangle measurements put each of 192 sampled object centres within 1.08 mm of its ground support.

On the Moon, the rock test counts submitted instances across all levels of detail and checks whether each sampled boulder meets the terrain. It records the gap under overhanging edges separately. The 40 m low-sun replay drew 235 rock instances and found ground contact on all 16 sampled boulders.

The measurements below compare the street build `07bfdbc6` with `6283fca7`, including reflected roofs. Both snapshots ran in fresh Edge WebGPU sessions on the RTX 3080 at 1920 × 1080, High, with TAA. Each route had 220 warmup frames and 150 measured frames moving at 50 m/s. The figures are whole-frame GPU times.

| Route | Previous median | Final median | Previous 95th | Final 95th |
| --- | ---: | ---: | ---: | ---: |
| Forest | 22.99 ms | 20.92 ms | 26.15 ms | 23.05 ms |
| Rocky | 23.37 ms | 21.01 ms | 25.88 ms | 23.87 ms |
| Cloud deck | 19.40 ms | 17.53 ms | 20.80 ms | 18.58 ms |
| Orbit | 9.10 ms | 9.05 ms | 9.95 ms | 9.66 ms |

At 800 × 450, the two street runs used the same brick façade, window coverage, 2,238 terrain patches and 1,020 resident pages. Over 120 frames, whole-frame GPU time changed from 2.824 to 2.801 ms at the median and from 3.615 to 3.070 ms at the 95th percentile. Scenery shading, which includes the window reflections, took 0.124 and 0.119 ms at the median.

With the finer recorded Earth tiles loaded, the settled runs held 1,252 resident pages and had the same camera, façade coverage and triangle count. The previous build measured 6.46 ms median and 7.58 ms at the 95th percentile. The final build measured 2.94 and 3.39 ms. Several GPU stages moved in this pair, so the figures describe the whole street scene. For comparison, runs started while that replay was still settling took 13.87 and 14.69 ms at the median.
