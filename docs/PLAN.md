# Portable Media Stack Plan — `Consort Radahn` (CachyPC ↔ Madhan-Zenbook)

## Orchestrator Role & Workflow

- **Role:** Orchestrator for a two-machine media setup (no direct machine access).
- **Execution:** Issue **one prompt at a time**, labeled **`PC`** or **`LAPTOP`**, and wait for that agent's report before issuing the next prompt.
- **Agent Rules (Apply to Every Phase):**
  - Back up before modifying anything; keep all backups/originals until every acceptance test passes.
  - Show exact commands and wait for user approval before executing each phase.
  - Never format, repartition, delete media, or print secrets/tokens/API keys.
  - Stop immediately on anything unexpected.
  - Verify container image tags and config options against current official documentation.
  - Provide a concrete rollback procedure for every phase.

---

## Goal

- A single Crucial X10 Pro 2TB SSD moves between **CachyPC** and **Madhan-Zenbook**.
- **Jellyfin** and **Suwayomi** (Local Source only) run via Docker Compose on whichever machine currently holds the SSD, using shared state stored on the SSD.
- **HiggsWatch** and **HAProxy** run only on **Madhan-Zenbook**.
- No VM or third server.

---

## Preflight Baseline

### PC — `CachyPC`

- **OS / User:** CachyOS, `madhan` (`1000:1000`), NVIDIA RTX 5060 Ti, Docker `29.10.2`.
- **Network:** LAN `192.168.1.3`, Tailscale `cachypc.tail4f7c3f.ts.net` (`100.107.114.105`), UFW.
- **Tailscale Serve:** Exposes `8096` and `4567`; **MagicDNS health warning present** (inspect before Phase 6).
- **SSD:** `/mnt/consort-radahn`, UUID `203C30A63C30793C`, `ntfs3`, currently mounted with `force`, `953 GiB` free, 20 Gbps USB; `Media/` owned `1000:1001`.
- **Jellyfin:** Native `12.4-2.1`, user `jellyfin` (`954`), `/var/lib/jellyfin` (`1007 MiB`), `/etc/jellyfin`, `/var/cache/jellyfin`.
- **Suwayomi:** Native `2.4.2366`, user service `suwayomi-server`, data `~/.local/share/Tachidesk` (`740 MiB`), Local Source = SSD `Media/Manga`.
- **HiggsWatch:** Running, DB `6.5 MiB`, commit `37bb470`.

### Laptop — `Madhan-Zenbook`

- **OS / User:** EndeavourOS, `madhan` (`1000:1001`), AMD Ryzen 7730U, Docker `29.10.2`, `182 GiB` free internal disk.
- **Network:** Tailscale `madhan-zenbook.tail4f7c3f.ts.net` (`100.77.145.23`), `firewalld`.
- **Tailscale Serve:** Exposes `6021` (also `443` and `6005` — **do not touch**).
- **SSD:** `fstab` currently mounts at `/mnt/ConsortRadahn` with `x-systemd.automount`.
- **Services:** Jellyfin `12.4` installed (disabled); no Suwayomi; no HAProxy.
- **HiggsWatch:** User service on `127.0.0.1:6021`, DB `4.3 MiB`, **repo has uncommitted changes**.
- **Power:** Lid close suspends only on battery.

---

## Architecture & Design Decisions

1. **Unified NTFS Mount (`/mnt/consort-radahn`)**
   - Media remains on NTFS (no repartitioning).
   - Both machines mount UUID `203C30A63C30793C` at `/mnt/consort-radahn` with `uid=1000,gid=1000`, without `force`.
   - Remove/disable the laptop's `/mnt/ConsortRadahn` automount and any auto-mount `fstab` entries so booting without the SSD never hangs.
   - Add `ENV{UDISKS_IGNORE}="1"` via udev for this UUID on both machines to prevent desktop automounter races.

2. **Portable State Image (`/mnt/radahn-state`)**
   - Create a `32 GiB` `ext4` image file on the SSD (e.g., `/mnt/consort-radahn/.radahn-state.img`), loop-mounted at `/mnt/radahn-state` with contents owned `1000:1000`.
   - Holds Jellyfin data/config and Suwayomi data (`Tachidesk`), giving SQLite/H2 full POSIX locking and journaling.

3. **Containerized Services (Docker Compose)**
   - Both Jellyfin and Suwayomi run as `1000:1000` with **pinned, identical image tags** on both machines:
     - Jellyfin: `>= 12.4`
     - Suwayomi: `>= 2.4.2366`
   - `restart: "no"` on all containers (lifecycle owned strictly by `radahn-stack`).
   - Publish ports on `127.0.0.1` only (`127.0.0.1:8096:8096`, `127.0.0.1:4567:4567`).
   - Mount `/mnt/consort-radahn` **read-only** (`:ro`) at the exact same path inside containers.
   - Use Compose long-syntax bind mounts with `create_host_path: false` **plus** an explicit `mountpoint -q` pre-flight check inside `radahn-stack` before `docker compose up`.

4. **Path Preservation & Per-Machine Hardware Transcoding**
   - Preserve Jellyfin's original internal paths (`/var/lib/jellyfin`, `/etc/jellyfin`, `/mnt/consort-radahn/...`) via bind mounts and `JELLYFIN_*_DIR` env vars so library IDs, item links, and API keys survive with zero full rescan.
   - Preserve Suwayomi's data path (`/home/suwayomi/.local/share/Tachidesk`) and `localSourcePath` (`/mnt/consort-radahn/Media/Manga`).
   - Keep Jellyfin transcode cache on each machine's internal disk (or tmpfs).
   - Keep hardware transcoding config (`encoding.xml`) per machine (NVIDIA NVENC via `nvidia-ctk` on PC; AMD VA-API via `/dev/dri` + numeric host `render` GID in `group_add` on laptop). Have `radahn-stack` copy the host's local `encoding.xml` into `/mnt/radahn-state` before starting Compose (and sync back on clean stop) rather than single-file bind-mounting `encoding.xml`.

5. **Automated Mount & Stack Lifecycle (`radahn-stack`)**
   - Triggered by a udev rule matching UUID `203C30A63C30793C` via a systemd unit bound to the SSD device (`BindsTo=`).
   - Start order: mount `/mnt/consort-radahn` → loop-mount `/mnt/radahn-state` → verify both with `mountpoint -q` → sync host `encoding.xml` → `docker compose up -d`.
   - Stop order: `docker compose down` → save host `encoding.xml` → unmount `/mnt/radahn-state` (confirm loop device detached) → unmount `/mnt/consort-radahn`.

6. **Safe Eject Command (`radahn-eject`)**
   - Stops `radahn-stack`, verifies containers are down, unmounts `/mnt/radahn-state` (detaching loop device), unmounts `/mnt/consort-radahn`, runs `sync`, and powers off the USB drive cleanly.

7. **HAProxy Failover on Laptop**
   - Listens on `127.0.0.1:18096` (Jellyfin) and `127.0.0.1:14567` (Suwayomi).
   - **Primary backend:** Local container (`127.0.0.1:8096` / `127.0.0.1:4567`).
   - **Backup backend:** PC over Tailscale (`cachypc.tail4f7c3f.ts.net` via `tailscale serve`).
   - Use **HTTP health checks** (`option httpchk` — `/health` for Jellyfin; verified status endpoint for Suwayomi), not plain TCP.
   - Inspect whether `tailscale serve` is HTTPS and configure TLS verification + SNI accordingly; resolve/verify the PC MagicDNS health warning before finalizing.

---

## Execution Phases (Stop After Each for Approval)

### Phase 0 — Backups & Pre-Checks (PC & Laptop)

- Back up on each machine's **internal disk**:
  - Jellyfin data and config (with Jellyfin stopped first).
  - Suwayomi `Tachidesk` data (PC).
  - Both HiggsWatch DBs **plus** JSON exports.
  - `/etc/fstab` on both machines.
- Inspect the laptop's uncommitted HiggsWatch git diff/status.
- Check Docker GPU passthrough readiness on both machines (NVIDIA Container Toolkit on PC; `/dev/dri` + `render` GID on laptop).
- Check PC's Tailscale MagicDNS health warning and `tailscale serve status`.
- Verify nothing else on the laptop references `/mnt/ConsortRadahn`.

### Phase 1 — Windows Check & Clean NTFS Mounts (PC & Laptop)

- Confirm with user whether Windows is used with this SSD (if yes, verify Fast Startup is disabled).
- If the NTFS volume has the dirty bit set, repair it with `chkdsk` in Windows—never mount with `force`.
- Standardize both machines on `/mnt/consort-radahn` (by UUID, `uid=1000,gid=1000`, no `force`, `UDISKS_IGNORE=1`, no blocking `fstab` automount).

### Phase 2 — Targeted Anime Folder Cleanup (PC, Approval Required)

- Rename `Seson 2` → `Season 02` in the _Slime 300 Years_ series folder (after user approval).
- List and report the three extra subfolders in _That Time I Got Reincarnated as a Slime_ — **do not rename or modify them**.

### Phase 3 — PC Container Stack & State Migration (PC)

- Create the `32 GiB` `ext4` image on `/mnt/consort-radahn` and mount at `/mnt/radahn-state`.
- **Copy** (do not move) Jellyfin and Suwayomi data into `/mnt/radahn-state`, adjusting ownership to `1000:1000`.
- Disable native Jellyfin and Suwayomi services on PC.
- Deploy Docker Compose (pinned tags, NVIDIA GPU config, `127.0.0.1` ports), `radahn-stack`, and `radahn-eject`.
- Verify Jellyfin libraries, item IDs, API key, hardware transcoding, and Suwayomi Local Source.

### Phase 4 — Laptop Stack & SSD Handoff (PC → Laptop)

- Run `radahn-eject` on PC, move SSD to laptop.
- Deploy matching Docker Compose (same pinned tags, AMD VA-API config, `127.0.0.1` ports), `radahn-stack`, and `radahn-eject` on laptop.
- Verify identical Jellyfin libraries/IDs (no full rescan), AMD transcoding, and Suwayomi Local Source.

### Phase 5 — HiggsWatch Consolidation (PC & Laptop)

- Compare entry counts and timestamps between PC (`6.5 MiB`) and laptop (`4.3 MiB`) HiggsWatch databases; present comparison to user.
- Wait for user to choose which DB to keep (no automatic merge or overwrite).
- Place chosen DB on laptop, handle uncommitted laptop repo changes cleanly, verify on `127.0.0.1:6021`, then disable HiggsWatch on PC.

### Phase 6 — HAProxy & HiggsWatch Endpoint Cutover (Laptop)

- Verify PC `tailscale serve` HTTPS/TLS behavior and MagicDNS resolution from laptop.
- Install and configure HAProxy on laptop (`127.0.0.1:18096` and `127.0.0.1:14567`) with HTTP health checks and TLS/SNI verification.
- Point HiggsWatch to `http://127.0.0.1:18096` (Jellyfin) and `http://127.0.0.1:14567` (Suwayomi).

### Phase 7 — Laptop Internal Caching & Music Sync (Laptop)

- Set HiggsWatch `manga_cache_dir` to `~/.local/share/higgswatch/manga-cache` with a `50 GB` cap (chapters saved manually via HiggsWatch UI).
- Sync SSD `Media/Music` (`~1.5 GiB`) to `~/Music/HiggsWatch` and configure `music_local_dir`; guard sync script so `--delete` **never** runs against a missing or empty source mount.
- Keep video caching disabled.

---

## Acceptance Tests

- [ ] **SSD in laptop:** Stream anime, read manga, and play music via HiggsWatch.
- [ ] **SSD in PC:** Stream anime, read manga, and play music from the laptop on home Wi-Fi **and** an external network (e.g., mobile hotspot).
- [ ] **PC asleep (SSD in PC):** Cached manga and local music still work on laptop; video cleanly shows as unavailable.
- [ ] **Round-trip swaps:** Run `radahn-eject` and move the SSD PC → Laptop → PC → Laptop → PC (twice each way) with zero database errors or full rescans.
- [ ] **Cold boots:** Reboot both PC and laptop **with** and **without** the SSD attached—no boot hangs, no auto-created empty mount directories.
- [ ] **PC browser access:** From PC, open HiggsWatch at `madhan-zenbook`'s Tailscale address (`6021`).
