// lib/rag/map-scan-version.ts
// The current version of map reading, saved on each scan
// (module_map_scans.scan_version). Bump it when a change to map reading needs
// existing modules re-read: the Modules & Files panel re-reads any scan with a
// lower version automatically, once. Each bump costs one vision call per map
// page in every campaign (about $0.40 a page on Opus), all on the app's API
// key, so bump only for a real improvement in map reading.
//
// 1: rooms and exits as text.
// 2: also saves each map page's image and each room's position on it.
// 3: traces where each corridor leads, and reads north as the top of the page.
// 4: reads the legend first, every wall, stairs and cave passages; finds the legend's place.

export const MAP_SCAN_VERSION = 4;
