#!/usr/bin/env python3
"""
Enrich OpenToDo raw media export (tmp/opentodo-raw.json) via the live HiggsWatch
lookup API and generate a ready-to-import HiggsWatch JSON snapshot plus report.

Stdlib only (urllib, json, difflib, time, pathlib). Zero external dependencies.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

API_BASE = os.environ.get("HIGGSWATCH_API_BASE", "http://127.0.0.1:6021").rstrip("/")
RAW_PATH = Path("tmp/opentodo-raw.json")
CACHE_PATH = Path("tmp/lookup-cache.json")
OUT_JSON_PATH = Path("tmp/higgswatch-migrated.json")
OUT_REPORT_PATH = Path("tmp/migration-report.md")

REQUEST_DELAY_SEC = 2.2
MAX_RETRIES = 4
CONFIDENCE_THRESHOLD = 0.48


def norm_text(s: str) -> str:
    s = s.lower().strip()
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def clean_query(title: str) -> str:
    """Strip common personal note suffixes like '(S2)' or '[Rewatch]' for lookup only."""
    q = title.strip()
    q = re.sub(r"\s*[\(\[][^\)\]]{1,24}[\)\]]\s*$", "", q).strip()
    return q or title.strip()


def title_similarity(query: str, candidate: dict[str, Any]) -> float:
    qn = norm_text(clean_query(query))
    if not qn:
        return 0.0
    names = [candidate.get("title") or ""]
    names.extend(candidate.get("altTitles") or [])
    best = 0.0
    for raw in names:
        cn = norm_text(raw)
        if not cn:
            continue
        if qn == cn:
            return 1.0
        if qn in cn or cn in qn:
            ratio = min(len(qn), len(cn)) / max(len(qn), len(cn))
            best = max(best, 0.78 + 0.20 * ratio)
        best = max(best, difflib.SequenceMatcher(None, qn, cn).ratio())
    return best


def http_get_json(url: str, timeout: int = 20) -> dict[str, Any]:
    for attempt in range(MAX_RETRIES):
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 429:
                retry_after = 15
                try:
                    body = json.loads(e.read().decode("utf-8"))
                    retry_after = int(body.get("error", {}).get("retry_after", 15))
                except Exception:
                    pass
                wait = max(retry_after, 5 * (2 ** attempt))
                print(f"  [429] rate limited, sleeping {wait}s...", flush=True)
                time.sleep(wait)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt + 1 >= MAX_RETRIES:
                raise
            wait = 3 * (attempt + 1)
            print(f"  [retry {attempt+1}] {e}, sleeping {wait}s...", flush=True)
            time.sleep(wait)
    raise RuntimeError(f"failed after {MAX_RETRIES} attempts: {url}")


def map_section(category: str, raw_section: str) -> tuple[str, bool, str]:
    """Return (sectionId, isRewatch, canonical_label) matching HiggsWatch DB defaults."""
    s = re.sub(r"\s+", " ", (raw_section or "").strip().lower())
    if category == "anime":
        if s in ("re watch", "rewatch", "re-watch"):
            return "anime-completed", True, "Rewatch"
        if s == "watching":
            return "anime-watching", False, "Watching"
        if s in ("to watch", "plan to watch"):
            return "anime-to-watch", False, "To Watch"
        if s == "on hold":
            return "anime-on-hold", False, "On Hold"
        if s == "dropped":
            return "anime-dropped", False, "Dropped"
        if "bitter" in s:
            return "anime-bitter", False, "Bitter & Completed"
        if "compl" in s:  # Completed, Complted, Completed Manga/Light Novel
            return "anime-completed", False, "Completed"
        return "anime-to-watch", False, "To Watch"

    if category == "manga":
        if s in ("re-read", "reread", "re read"):
            return "manga-completed", True, "ReRead"
        if s == "reading":
            return "manga-reading", False, "Reading"
        if s in ("to read", "plan to read"):
            return "manga-to-read", False, "To Read"
        if s == "marinate":
            return "manga-marinate", False, "Marinate"
        if "hiatus" in s or "axed" in s or s == "on hold":
            return "manga-hiatus", False, "Hiatus/Axed"
        if s == "dropped":
            return "manga-dropped", False, "Dropped"
        if "compl" in s:
            return "manga-completed", False, "Completed"
        return "manga-to-read", False, "To Read"

    # movie
    if s in ("re watch", "rewatch", "re-watch"):
        return "movie-completed", True, "ReWatch"
    if s == "dropped":
        return "movie-dropped", False, "Dropped"
    if "compl" in s:
        return "movie-completed", False, "Completed"
    return "movie-to-watch", False, "To Watch"


def section_priority(canonical_label: str) -> int:
    order = {
        "Watching": 100,
        "Reading": 100,
        "Rewatch": 90,
        "ReRead": 90,
        "ReWatch": 90,
        "Completed": 80,
        "Bitter & Completed": 75,
        "On Hold": 60,
        "Marinate": 55,
        "Hiatus/Axed": 50,
        "To Watch": 40,
        "To Read": 40,
        "Dropped": 10,
    }
    return order.get(canonical_label, 0)


def make_id(prefix: str, idx: int) -> str:
    return f"{prefix}_mig_{idx:04d}"


def load_cache() -> dict[str, Any]:
    if CACHE_PATH.exists():
        try:
            return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_cache(cache: dict[str, Any]) -> None:
    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(cache, indent=2), encoding="utf-8")


def main() -> None:
    if not RAW_PATH.exists():
        print(f"ERROR: {RAW_PATH} not found", file=sys.stderr)
        sys.exit(1)

    boot = http_get_json(f"{API_BASE}/api/v1/bootstrap")
    sections = boot["sections"]
    subcategories = boot["subcategories"]
    preferences = boot.get("preferences")

    raw_data = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    all_raw: list[dict[str, Any]] = []
    for cat in ("anime", "manga", "movie"):
        all_raw.extend(raw_data.get(cat, []))

    # Deduplicate exact case-insensitive titles within same category.
    deduped: dict[tuple[str, str], dict[str, Any]] = {}
    duplicates_removed: list[dict[str, str]] = []
    for item in all_raw:
        cat = item["category"]
        title = item["title"].strip()
        sec_id, is_rw, sec_label = map_section(cat, item.get("section", ""))
        key = (cat, title.lower())
        rec = {
            "category": cat,
            "title": title,
            "raw_section": item.get("section", ""),
            "sectionId": sec_id,
            "isRewatch": is_rw,
            "secLabel": sec_label,
        }
        if key in deduped:
            existing = deduped[key]
            if section_priority(sec_label) > section_priority(existing["secLabel"]):
                duplicates_removed.append({
                    "category": cat,
                    "title": title,
                    "dropped_section": existing["raw_section"],
                    "kept_section": item.get("section", ""),
                })
                deduped[key] = rec
            else:
                duplicates_removed.append({
                    "category": cat,
                    "title": title,
                    "dropped_section": item.get("section", ""),
                    "kept_section": existing["raw_section"],
                })
        else:
            deduped[key] = rec

    items = list(deduped.values())
    print(f"Loaded {len(all_raw)} raw entries -> {len(items)} unique ({len(duplicates_removed)} duplicates removed)", flush=True)

    cache = load_cache()
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    entries: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    external_id_to_entry_id: dict[str, str] = {}
    entry_related_external: dict[str, list[str]] = {}
    entry_has_banner: dict[str, bool] = {}

    default_sub_map = {"anime": "Default", "manga": "Manga", "movie": "English"}
    stats = {
        "with_cover": 0,
        "multi_season": 0,
        "with_labels": 0,
        "unmatched": 0,
    }

    for i, item in enumerate(items, start=1):
        cat = item["category"]
        title = item["title"]
        sec_id = item["sectionId"]
        is_rw = item["isRewatch"]
        sec_label = item["secLabel"]
        cache_key = f"{cat}::{norm_text(title)}"

        detail: dict[str, Any] | None = None
        best_score = 0.0

        if cache_key in cache:
            cached = cache[cache_key]
            detail = cached.get("detail")
            best_score = float(cached.get("score", 0.0))
        else:
            q = urllib.parse.quote(clean_query(title))
            try:
                search_res = http_get_json(f"{API_BASE}/api/v1/lookup?category={cat}&q={q}")
                candidates = search_res.get("results") or []
                time.sleep(REQUEST_DELAY_SEC)

                ranked = sorted(
                    ((title_similarity(title, c), c) for c in candidates),
                    key=lambda x: x[0],
                    reverse=True,
                )
                if ranked and ranked[0][0] >= CONFIDENCE_THRESHOLD:
                    best_score, best_cand = ranked[0]
                    prov = best_cand["provider"]
                    ext_id = best_cand["id"]
                    detail = http_get_json(
                        f"{API_BASE}/api/v1/lookup/detail?category={cat}&provider={prov}&id={ext_id}"
                    )
                    time.sleep(REQUEST_DELAY_SEC)
                else:
                    best_score = ranked[0][0] if ranked else 0.0
                    detail = None
            except Exception as err:
                print(f"  [{i}/{len(items)}] WARN lookup failed for {title!r}: {err}", flush=True)
                detail = None
                best_score = 0.0

            cache[cache_key] = {"score": round(best_score, 3), "detail": detail}
            if i % 5 == 0:
                save_cache(cache)

        entry_id = make_id("entry", i)
        is_completed_like = is_rw or sec_label in ("Completed", "Bitter & Completed")
        is_home = is_rw or sec_label in ("Watching", "Reading", "To Watch", "To Read")

        valid_subs = subcategories.get(cat, [])
        sub = default_sub_map[cat]
        cover_url = ""
        labels: list[str] = []
        parts: list[dict[str, Any]] = []
        has_banner = False

        if detail:
            cand_sub = detail.get("subcategory") or sub
            sub = cand_sub if cand_sub in valid_subs else sub
            cover_url = detail.get("coverUrl") or ""
            has_banner = bool(detail.get("hasBannerImage"))
            labels = list(detail.get("labels") or [])[:6]

            if cat != "movie":
                raw_parts = detail.get("parts") or []
                for p_idx, rp in enumerate(raw_parts):
                    total = rp.get("total")
                    cur = int(total) if (is_completed_like and isinstance(total, int) and total > 0) else 0
                    parts.append({
                        "id": f"part_{i:04d}_{p_idx:02d}",
                        "label": rp.get("label") or f"Part {p_idx+1}",
                        "current": cur,
                        "total": total if (isinstance(total, int) and total > 0) else None,
                        "order": p_idx,
                    })

            ext_id = str(detail.get("id") or "")
            if detail.get("provider") == "anilist" and ext_id:
                external_id_to_entry_id[ext_id] = entry_id
                for sid in detail.get("seasonExternalIds") or []:
                    external_id_to_entry_id[str(sid)] = entry_id
                entry_related_external[entry_id] = [str(x) for x in (detail.get("relatedExternalIds") or [])]

            if cover_url:
                stats["with_cover"] += 1
            if cat == "anime" and len(parts) > 1:
                stats["multi_season"] += 1
            if labels:
                stats["with_labels"] += 1
            final_title = title  # Keep exact OpenToDo title so user recognizes every item
            if best_score < 0.72:
                unmatched.append({
                    "category": cat,
                    "title": title,
                    "section": item["raw_section"],
                    "reason": f"low confidence ({best_score:.2f}) -> matched '{detail.get('title')}'",
                })
        else:
            stats["unmatched"] += 1
            if cat != "movie":
                parts.append({
                    "id": f"part_{i:04d}_00",
                    "label": "Season 1" if cat == "anime" else "Main Story",
                    "current": 0,
                    "total": None,
                    "order": 0,
                })
            final_title = title
            unmatched.append({
                "category": cat,
                "title": title,
                "section": item["raw_section"],
                "reason": f"no confident match (best={best_score:.2f})",
            })

        entry_has_banner[entry_id] = has_banner
        entries.append({
            "id": entry_id,
            "title": final_title,
            "category": cat,
            "subcategory": sub,
            "sectionId": sec_id,
            "isHome": is_home,
            "isBanner": False,
            "isRewatch": is_rw,
            "labels": labels,
            "rating": "Unrated",
            "coverUrl": cover_url,
            "parts": parts,
            "relatedIds": [],
            "createdAt": now_iso,
            "updatedAt": now_iso,
        })

        if i % 10 == 0 or i == len(items):
            print(f"  Progress: {i}/{len(items)} (covers={stats['with_cover']}, unmatched={stats['unmatched']})", flush=True)

    save_cache(cache)

    # Set isBanner=true on up to 5 active entries that have genuine widescreen bannerImage.
    banner_count = 0
    for sec_target in ("anime-watching", "manga-reading", "anime-to-watch", "manga-to-read"):
        for e in entries:
            if banner_count >= 5:
                break
            if e["sectionId"] == sec_target and not e["isRewatch"] and entry_has_banner.get(e["id"]):
                e["isBanner"] = True
                banner_count += 1
        if banner_count >= 5:
            break

    # Auto-link related entries bidirectionally using AniList relations.
    by_id = {e["id"]: e for e in entries}
    link_pairs: set[tuple[str, str]] = set()
    for eid, rel_ext_ids in entry_related_external.items():
        for rx in rel_ext_ids:
            target_eid = external_id_to_entry_id.get(rx)
            if not target_eid or target_eid == eid:
                continue
            pair = (min(eid, target_eid), max(eid, target_eid))
            if pair in link_pairs:
                continue
            link_pairs.add(pair)
            by_id[eid]["relatedIds"].append(target_eid)
            by_id[target_eid]["relatedIds"].append(eid)

    linked_entries_count = sum(1 for e in entries if e["relatedIds"])

    payload = {
        "version": boot.get("version", 3),
        "exportedAt": now_iso,
        "entries": entries,
        "sections": sections,
        "subcategories": subcategories,
        "preferences": preferences,
    }
    OUT_JSON_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    # Write migration report.
    lines = [
        "# HiggsWatch OpenToDo Migration Report",
        "",
        f"- Generated: `{now_iso}`",
        f"- Raw OpenToDo tasks: **{len(all_raw)}**",
        f"- Unique entries imported: **{len(entries)}**",
        f"- Duplicates removed: **{len(duplicates_removed)}**",
        f"- Entries with cover art: **{stats['with_cover']}**",
        f"- Anime with multi-season breakdown: **{stats['multi_season']}**",
        f"- Entries with genre labels: **{stats['with_labels']}**",
        f"- Auto-linked related entries: **{linked_entries_count}** ({len(link_pairs)} pairs)",
        f"- Banner heroes selected: **{banner_count}**",
        "",
    ]
    if duplicates_removed:
        lines.append("## Duplicates Removed")
        for d in duplicates_removed:
            lines.append(f"- `{d['category']}` **{d['title']}** (dropped `{d['dropped_section']}`, kept `{d['kept_section']}`)")
        lines.append("")

    lines.append(f"## Needs Manual Review ({len(unmatched)})")
    if unmatched:
        for u in unmatched:
            lines.append(f"- `{u['category']}` **{u['title']}** (`{u['section']}`) — {u['reason']}")
    else:
        lines.append("- None! All titles matched with high confidence.")
    lines.append("")

    OUT_REPORT_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"Done! Wrote {OUT_JSON_PATH} and {OUT_REPORT_PATH}", flush=True)


if __name__ == "__main__":
    main()
