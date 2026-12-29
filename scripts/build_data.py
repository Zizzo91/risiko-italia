#!/usr/bin/env python3
"""
Risiko Italia — generazione asset cartografici da confini ISTAT.

Fonte: openpolis/geojson-italy @ tag 2026.2 (derivato da ISTAT, 1 gen 2026,
CC-BY), file topojson/limits_IT_all.topo.json. Contiene regioni, province e
comuni in un'unica topologia con archi condivisi: l'adiacenza è esatta
(nessuna approssimazione geometrica).

Uscita (data/):
  catalog.json               -> elenchi regioni/province/comuni + metadati
  scopes/regioni.json        -> mappa 20 regioni, adiacenza, gruppi bonus
  scopes/prov/<reg>.json     -> 20 mappe provinciali (una per regione)
  scopes/com/<prov>.json     -> 110 mappe comunali (una per provincia)
  cross_adj.json             -> adiacenze comunali tra province confinanti

I file comuni usano una proiezione nazionale comune, così due province
vicine possono essere unite lato client senza ricalcolare nulla.
"""
from __future__ import annotations

import collections
import heapq
import json
import math
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SOURCE_URL = (
    "https://raw.githubusercontent.com/openpolis/geojson-italy/2026.2/"
    "topojson/limits_IT_all.topo.json"
)
CACHE = ROOT / "scripts" / ".cache_limits_IT_all.topo.json"

REGION_GROUPS = [
    ("Nord-Ovest", 4, ["01", "02", "03", "07"]),
    ("Nord-Est", 4, ["04", "05", "06", "08"]),
    ("Centro", 4, ["09", "10", "11", "12"]),
    ("Sud", 6, ["13", "14", "15", "16", "17", "18"]),
    ("Isole", 2, ["19", "20"]),
]

REGION_SHORT = {
    "02": "Valle d'Aosta",
    "04": "Trentino-Alto Adige",
    "06": "Friuli-Venezia Giulia",
}


def load_source() -> dict:
    if CACHE.exists():
        return json.loads(CACHE.read_text())
    print("Scarico", SOURCE_URL, file=sys.stderr)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(SOURCE_URL, timeout=120) as r:
        raw = r.read()
    CACHE.write_bytes(raw)
    return json.loads(raw)


def decode_arcs(topo: dict) -> list[list[tuple[float, float]]]:
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]
    out = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sx + tx, y * sy + ty))
        out.append(pts)
    return out


def dp_simplify(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """Douglas–Peucker sugli archi condivisi: mantiene la topologia esatta."""
    if len(pts) <= 2:
        return pts
    x1, y1 = pts[0]
    x2, y2 = pts[-1]
    dx, dy = x2 - x1, y2 - y1
    denom = math.hypot(dx, dy)
    far = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        x, y = pts[i]
        if denom < 1e-12:
            d = math.hypot(x - x1, y - y1)
        else:
            d = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / denom
        if d > far:
            far, idx = d, i
    if far <= tol:
        return [pts[0], pts[-1]]
    left = dp_simplify(pts[: idx + 1], tol)
    right = dp_simplify(pts[idx:], tol)
    return left[:-1] + right


def simplify_arcs(arcs: list, tol_deg: float) -> list:
    return [dp_simplify(a, tol_deg) for a in arcs]


def geometry_rings(geom: dict) -> list[list[int]]:
    """Restituisce gli anelli come liste di indici di arco (positivi)."""
    c = geom["arcs"]
    if geom["type"] == "Polygon":
        raw_rings = c
    elif geom["type"] == "MultiPolygon":
        raw_rings = [ring for poly in c for ring in poly]
    else:
        return []
    return [[a if a >= 0 else ~a for a in ring] for ring in raw_rings]


def geometry_coords(geom: dict, arcs: list) -> list[list[tuple[float, float]]]:
    """Ricostruisce gli anelli rispettando gli archi invertiti (~i) del TopoJSON.

    Senza invertire gli archi negativi i confini non si chiudono e tra i
    poligoni vicini si aprono fessure triangolari (spazi di sfondo vuoti).
    """
    raw = geom["arcs"]
    ring_indices = raw if geom["type"] == "Polygon" else [r for poly in raw for r in poly]
    rings = []
    for ring in ring_indices:
        pts = []
        for idx in ring:
            a = arcs[idx] if idx >= 0 else arcs[~idx][::-1]
            pts.extend(a if not pts else a[1:])
        rings.append(pts)
    return rings


def ring_area_centroid(pts: list[tuple[float, float]]):
    a2 = cx = cy = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cr = x0 * y1 - x1 * y0
        a2 += cr
        cx += (x0 + x1) * cr
        cy += (y0 + y1) * cr
    if abs(a2) < 1e-12:
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        return 0.0, (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    return abs(a2) / 2, cx / (3 * a2), cy / (3 * a2)


def geom_stats(rings) -> dict:
    best_area = -1.0
    label = (0.0, 0.0)
    total_area = 0.0
    xs, ys = [], []
    for pts in rings:
        if len(pts) < 3:
            continue
        area, cx, cy = ring_area_centroid(pts)
        total_area += area
        # il cerchio più grande (isola principale) dà un punto etichetta
        # che cade quasi sempre dentro la forma
        if area > best_area:
            best_area = area
            label = (cx, cy)
        for x, y in pts:
            xs.append(x)
            ys.append(y)
    if not xs:
        return {"label": (0.0, 0.0), "bbox": (0.0, 0.0, 0.0, 0.0), "area": 0.0}
    return {
        "label": label,
        "bbox": (min(xs), min(ys), max(xs), max(ys)),
        "area": total_area,
    }


def adjacency(geoms: list[dict], codes: list[str]) -> dict[str, set[str]]:
    by_arc = collections.defaultdict(list)
    for g, code in zip(geoms, codes):
        for ring in geometry_rings(g):
            for idx in set(ring):
                if code not in by_arc[idx]:
                    by_arc[idx].append(code)
    adj = {c: set() for c in codes}
    for sharing in by_arc.values():
        if len(sharing) < 2:
            continue
        for a in sharing:
            for b in sharing:
                if a != b:
                    adj[a].add(b)
    return adj


def project_factory(bbox, width=1000.0, height=760.0, pad=34.0):
    x0, y0, x1, y1 = bbox
    # correzione longitudine per la latitudine media: forma più simile al vero
    lat_mid = (y0 + y1) / 2
    kx = math.cos(math.radians(lat_mid))
    span_x = max((x1 - x0) * kx, 1e-6)
    span_y = max(y1 - y0, 1e-6)
    scale = min((width - 2 * pad) / span_x, (height - 2 * pad) / span_y)
    ox = (width - span_x * scale) / 2 - x0 * kx * scale
    oy = (height - span_y * scale) / 2 + y1 * scale

    def project(lon: float, lat: float):
        return (round(lon * kx * scale + ox, 2), round(-lat * scale + oy, 2))

    return project


def paths_for_geoms(geoms, codes, arcs, project) -> dict[str, dict]:
    out = {}
    for g, code in zip(geoms, codes):
        rings = geometry_coords(g, arcs)
        parts = []
        for pts in rings:
            if len(pts) < 3:
                continue
            coords = [project(x, y) for x, y in pts]
            parts.append("M" + "L".join(f"{x},{y}" for x, y in coords) + "Z")
        stats = geom_stats(rings)
        lx, ly = project(*stats["label"])
        bx0, by0 = project(stats["bbox"][0], stats["bbox"][3])
        bx1, by1 = project(stats["bbox"][2], stats["bbox"][1])
        out[code] = {
            "d": "".join(parts),
            "label": [round(lx, 1), round(ly, 1)],
            "bbox": [round(bx0, 1), round(by0, 1), round(bx1, 1), round(by1, 1)],
            "area": round(stats["area"], 7),
        }
    return out


def add_sea_bridges(ids: list[str], adj: dict[str, set[str]], labels: dict[str, tuple]) -> list[list[str]]:
    """Collega componenti sconnesse (isole) con ponti marittimi artificiali."""
    bridges = []
    components = []
    seen = set()
    for start in ids:
        if start in seen:
            continue
        comp = []
        stack = [start]
        seen.add(start)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nb in adj[cur]:
                if nb in seen:
                    continue
                if nb not in ids:
                    continue
                seen.add(nb)
                stack.append(nb)
        # componente trovata; dopo averle enumerate tutte, colleghiamo
        # ripetutamente le due componenti più vicine
        components.append(comp)
    while len(components) > 1:
        best = None
        for i in range(len(components)):
            for j in range(i + 1, len(components)):
                dist, a, b = min(
                    (
                        math.dist(labels[x], labels[y]), x, y
                    )
                    for x in components[i]
                    for y in components[j]
                )
                if best is None or dist < best[0]:
                    best = (dist, i, j, a, b)
        _, i, j, x, y = best
        adj[x].add(y)
        adj[y].add(x)
        bridges.append([x, y])
        components[i].extend(components[j])
        components.pop(j)
    return bridges


def balanced_zones(ids: list[str], adj: dict[str, set[str]], labels: dict[str, tuple], k: int):
    """Zone connesse e bilanciate: wavefront multi-sorgente con priorità alla zona più piccola."""
    k = max(1, min(k, len(ids)))
    if k == 1:
        return [list(ids)]
    seeds = [min(ids, key=lambda c: labels[c][0] + labels[c][1])]
    while len(seeds) < k:
        nxt = max(
            (c for c in ids if c not in seeds),
            key=lambda c: min(math.dist(labels[c], labels[s]) for s in seeds),
        )
        seeds.append(nxt)
    zones = {s: [s] for s in seeds}
    frontiers = {s: collections.deque([s]) for s in seeds}
    remaining = set(ids) - set(seeds)
    while remaining:
        progressed = False
        for s in sorted(seeds, key=lambda x: len(zones[x])):
            if not frontiers[s]:
                continue
            cur = frontiers[s].popleft()
            progressed = True
            for nb in adj[cur]:
                if nb in remaining:
                    remaining.remove(nb)
                    zones[s].append(nb)
                    frontiers[s].append(nb)
        if not progressed:
            # componenti sconnesse residue (isole): assegna alla zona più vicina
            for c in sorted(remaining):
                s = min(seeds, key=lambda x: math.dist(labels[c], labels[x]))
                zones[s].append(c)
            remaining.clear()
    return [sorted(z) for z in zones.values() if z]


def clean_name(name: str) -> str:
    return REGION_SHORT.get(name, name.split("/")[0].strip())


def main():
    topo = load_source()
    raw_arcs = decode_arcs(topo)
    objs = topo["objects"]
    # tolleranza ~0.45 px nella proiezione nazionale comune: taglia i
    # vertici ridondanti senza alterare la forma né l'adiacenza
    sx, sy = topo["transform"]["scale"]
    span_deg = 13.0
    px_per_deg = (2000.0 - 60.0) / span_deg * math.cos(math.radians(42))
    tol_deg = 0.45 / px_per_deg
    arcs = simplify_arcs(raw_arcs, tol_deg)
    print(f"Semplificazione archi: tol={tol_deg:.5f}° "
          f"({sum(len(a) for a in raw_arcs)} -> {sum(len(a) for a in arcs)} vertici)")

    reg_g = objs["regions"]["geometries"]
    prov_g = objs["provinces"]["geometries"]
    com_g = objs["municipalities"]["geometries"]

    reg_codes = [g["properties"]["reg_istat_code"] for g in reg_g]
    prov_codes = [g["properties"]["prov_istat_code"] for g in prov_g]
    com_codes = [g["properties"]["com_istat_code"] for g in com_g]

    reg_props = {g["properties"]["reg_istat_code"]: g["properties"] for g in reg_g}
    prov_props = {g["properties"]["prov_istat_code"]: g["properties"] for g in prov_g}
    com_props = {g["properties"]["com_istat_code"]: g["properties"] for g in com_g}

    reg_coords = {c: geometry_coords(g, arcs) for g, c in zip(reg_g, reg_codes)}
    prov_coords = {c: geometry_coords(g, arcs) for g, c in zip(prov_g, prov_codes)}
    com_coords = {c: geometry_coords(g, arcs) for g, c in zip(com_g, com_codes)}

    reg_geom_stats = {c: geom_stats(r) for c, r in reg_coords.items()}
    prov_geom_stats = {c: geom_stats(r) for c, r in prov_coords.items()}
    com_geom_stats = {c: geom_stats(r) for c, r in com_coords.items()}

    reg_adj = adjacency(reg_g, reg_codes)
    prov_adj = adjacency(prov_g, prov_codes)
    com_adj = adjacency(com_g, com_codes)

    # ── proiezione nazionale per i comuni (permette l'unione di 2 province) ──
    all_com_bbox = (
        min(s["bbox"][0] for s in com_geom_stats.values()),
        min(s["bbox"][1] for s in com_geom_stats.values()),
        max(s["bbox"][2] for s in com_geom_stats.values()),
        max(s["bbox"][3] for s in com_geom_stats.values()),
    )
    com_project = project_factory(all_com_bbox, width=2000.0, height=2400.0, pad=30.0)
    com_paths = paths_for_geoms(com_g, com_codes, arcs, com_project)
    com_labels = {c: com_paths[c]["label"] for c in com_codes}

    def write_json(path: Path, obj):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False))

    # ── 1. Catalogo ─────────────────────────────────────────────────────
    prov_by_reg = collections.defaultdict(list)
    com_by_prov = collections.defaultdict(list)
    for c in prov_codes:
        prov_by_reg[prov_props[c]["reg_istat_code"]].append(c)
    for c in com_codes:
        com_by_prov[com_props[c]["prov_istat_code"]].append(c)

    catalog = {
        "source": "ISTAT / openpolis geojson-italy 2026.2 (confini 1 gen 2026, CC-BY)",
        "regions": [
            {
                "id": c,
                "name": clean_name(reg_props[c]["reg_name"]),
                "official": reg_props[c]["reg_name"],
                "iso": reg_props[c]["reg_iso_3166_2"],
                "provinces": [prov_props[p]["prov_acr"] for p in prov_by_reg[c]],
            }
            for c in sorted(reg_codes)
        ],
        "provinces": [
            {
                "id": c,
                "name": prov_props[c]["prov_name"],
                "acr": prov_props[c]["prov_acr"],
                "reg": prov_props[c]["reg_istat_code"],
                "comuni": len(com_by_prov[c]),
                "neighbors": sorted(prov_adj[c]),
            }
            for c in sorted(prov_codes)
        ],
        "comuniTotal": len(com_codes),
    }
    write_json(DATA / "catalog.json", catalog)

    # ── 2. Scope: Regioni (20 territori) ────────────────────────────────
    reg_bbox = (
        min(s["bbox"][0] for s in reg_geom_stats.values()),
        min(s["bbox"][1] for s in reg_geom_stats.values()),
        max(s["bbox"][2] for s in reg_geom_stats.values()),
        max(s["bbox"][3] for s in reg_geom_stats.values()),
    )
    reg_project = project_factory(reg_bbox, width=1000.0, height=820.0, pad=24.0)
    reg_paths = paths_for_geoms(reg_g, reg_codes, arcs, reg_project)
    reg_labels = {c: reg_paths[c]["label"] for c in reg_codes}
    reg_scope_adj = {c: set(reg_adj[c]) for c in reg_codes}
    reg_bridges = add_sea_bridges(reg_codes, reg_scope_adj, reg_labels)
    write_json(DATA / "scopes" / "regioni.json", {
        "level": "regioni",
        "key": "IT",
        "label": "Italia · 20 regioni",
        "viewBox": [0, 0, 1000, 820],
        "territories": [
            {
                "id": c,
                "name": clean_name(reg_props[c]["reg_name"]),
                "sub": reg_props[c]["reg_iso_3166_2"],
                **reg_paths[c],
            }
            for c in reg_codes
        ],
        "adj": {c: sorted(reg_scope_adj[c]) for c in reg_codes},
        "sea": reg_bridges,
        "groups": [
            {"name": n, "bonus": b, "members": ids}
            for n, b, ids in REGION_GROUPS
        ],
    })
    print("regioni:", len(reg_codes), "ponti mare:", reg_bridges)

    # ── 3. Scope: Province di ciascuna regione ─────────────────────────
    for reg in sorted(reg_codes):
        ids = sorted(prov_by_reg[reg])
        if len(ids) < 2:
            continue
        bbox = (
            min(prov_geom_stats[c]["bbox"][0] for c in ids),
            min(prov_geom_stats[c]["bbox"][1] for c in ids),
            max(prov_geom_stats[c]["bbox"][2] for c in ids),
            max(prov_geom_stats[c]["bbox"][3] for c in ids),
        )
        pr = project_factory(bbox, width=1000.0, height=760.0, pad=34.0)
        paths = {}
        for c in ids:
            paths[c] = paths_for_geoms(
                [prov_g[prov_codes.index(c)]], [c], arcs, pr
            )[c]
        labels = {c: paths[c]["label"] for c in ids}
        adj = {c: set(prov_adj[c]) & set(ids) for c in ids}
        bridges = add_sea_bridges(ids, adj, labels)
        k = 1 if len(ids) <= 3 else (2 if len(ids) <= 8 else 3)
        zones = balanced_zones(ids, adj, labels, k)
        groups = [
            {
                "name": f"Zona {i + 1}",
                "bonus": max(2, min(8, round(len(z) / 2) + 1)),
                "members": sorted(z),
            }
            for i, z in enumerate(zones)
        ]
        write_json(DATA / "scopes" / "prov" / f"{reg}.json", {
            "level": "province",
            "key": reg,
            "label": f"{clean_name(reg_props[reg]['reg_name'])} · {len(ids)} province",
            "viewBox": [0, 0, 1000, 760],
            "territories": [
                {
                    "id": c,
                    "name": prov_props[c]["prov_name"],
                    "sub": prov_props[c]["prov_acr"],
                    **paths[c],
                }
                for c in ids
            ],
            "adj": {c: sorted(adj[c]) for c in ids},
            "sea": bridges,
            "groups": groups,
        })

    # ── 4. Scope: Comuni di ciascuna provincia ─────────────────────────
    for prov in sorted(prov_codes):
        ids = sorted(com_by_prov[prov])
        if len(ids) < 2:
            continue
        adj = {c: set(com_adj[c]) & set(ids) for c in ids}
        labels = {c: com_labels[c] for c in ids}
        bridges = add_sea_bridges(ids, adj, labels)
        k = max(2, min(6, round(math.sqrt(len(ids)) / 3.5)))
        zones = balanced_zones(ids, adj, labels, k)
        groups = [
            {
                "name": f"Comprensorio {i + 1}",
                "bonus": max(2, min(12, round(len(z) / 8) + 1)),
                "members": sorted(z),
            }
            for i, z in enumerate(zones)
        ]
        # Inquadra la singola provincia (i comuni sono in coordinate nazionali)
        bboxes = [com_paths[c]["bbox"] for c in ids]
        min_x = min(b[0] for b in bboxes)
        min_y = min(b[1] for b in bboxes)
        max_x = max(b[2] for b in bboxes)
        max_y = max(b[3] for b in bboxes)
        w = max_x - min_x
        h = max_y - min_y
        pad = max(w, h) * 0.06
        vw, vh = w + pad * 2, h + pad * 2
        if vw / vh < 1000 / 760:
            vw = vh * (1000 / 760)
        else:
            vh = vw * (760 / 1000)
        cx, cy = (min_x + max_x) / 2, (min_y + max_y) / 2
        com_view_box = [round(cx - vw / 2, 1), round(cy - vh / 2, 1), round(vw, 1), round(vh, 1)]
        write_json(DATA / "scopes" / "com" / f"{prov}.json", {
            "level": "comuni",
            "key": prov,
            "label": f"{prov_props[prov]['prov_name']} · {len(ids)} comuni",
            "viewBox": com_view_box,
            "territories": [
                {
                    "id": c,
                    "name": com_props[c]["name"],
                    "sub": prov_props[prov]["prov_acr"],
                    **com_paths[c],
                }
                for c in ids
            ],
            "adj": {c: sorted(adj[c]) for c in ids},
            "sea": bridges,
            "groups": groups,
        })

    # ── 5. Adiacenze comunali tra province confinanti ──────────────────
    cross = collections.defaultdict(set)
    for a in com_codes:
        pa = com_props[a]["prov_istat_code"]
        for b in com_adj[a]:
            pb = com_props[b]["prov_istat_code"]
            if pa < pb:
                cross[f"{pa}_{pb}"].add((a, b))
    write_json(DATA / "cross_adj.json", {
        k: [list(p) for p in sorted(v)] for k, v in sorted(cross.items())
    })

    # ── 6. Mappa provincia -> province vicine (per 2 province comuni) ──
    prov_neighbors = {
        c: sorted({prov_props[n]["prov_istat_code"] for n in prov_adj[c]
                   if prov_props[n]["prov_istat_code"] in com_by_prov
                   and len(com_by_prov[prov_props[n]["prov_istat_code"]]) >= 2})
        for c in prov_codes
    }
    write_json(DATA / "prov_neighbors.json", prov_neighbors)

    total_size = sum(p.stat().st_size for p in DATA.rglob("*.json"))
    print(f"Fatto: {total_size / 1024 / 1024:.1f} MB di asset in {DATA}")


if __name__ == "__main__":
    main()
