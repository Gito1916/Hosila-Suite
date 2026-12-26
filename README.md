<div align="center">
  <img src="./hosila-logo.png" alt="Hosila Logo" width="72" height="72" />
  <h1>Hosila Suite</h1>
  <p><strong>Business software. Without the complexity.</strong></p>
  <p>Dependable, offline-ready hospitality software for hotels, restaurants, and central stores.</p>
  <p>
    <a href="https://hosila.com">Website</a> ·
    <a href="https://hosila.com/downloads">Downloads</a> ·
    <a href="https://hosila.com/pricing">Pricing</a> ·
    <a href="https://hosila.com/docs/">User Guides</a> ·
    <a href="https://hosila.com/contact">Contact Sales</a>
  </p>
</div>

---

## Suite Overview

| Product | Purpose | Platform | Status |
| --- | --- | --- | --- |
| **Hosila PMS** | Hotel property management, front desk, reservations, integrated dining & accounting | Windows Host + LAN Web Clients | **Available** |
| **Hosila IMS** | Kitchen, bar & central store inventory, unit conversions & market purchasing | Native Windows Desktop (Tauri + Rust) | **Available** |
| **Hosila POS** | Standalone point-of-sale for restaurants, bars, lounges & retail supermarkets | Native Windows Desktop (Tauri + Rust) + Multi-Lane LAN | **Available** |
| **Hosila Website** | Product marketing, downloads, release notes, user guides & sales contact | Pure HTML/CSS/JS + Starlight (`hosila.com`) | **Live** |
| **Hosila Keygen** | Internal Ed25519 (`HSL1`) offline activation key tools (desktop & private admin PWA) | Internal Tooling | **Internal Only** |

---

## Products

### 1. Hosila PMS (`Hosila PMS/`)
Complete hotel and guest house management designed to run smoothly on your property's own hardware—with zero dependency on cloud internet for daily operations.

- **Front Desk & Room Board:** Color-coded room statuses, fast guest check-ins/check-outs, 14/21-day visual booking chart, and a Housekeeping Check-In Guard that blocks accidental check-ins into dirty or maintenance rooms.
- **Billing & Accounting:** Split Company vs. Personal folios, Corporate City Ledger for unpaid invoices, Night Audit with automatic daily backups, cash handover tracking, and role-based permissions with permanent audit logs for voids and waivers.
- **Integrated Hotel Dining:** Built-in restaurant & bar billing module with kitchen dockets and direct **Post-to-Room** folio charging (can be toggled off for room-only properties).
- **Multi-Desk Property Wi-Fi Sync:** Install once on the main Reception Windows PC; additional front-desk laptops, restaurant/bar tablets, and manager offices connect live over your property Wi-Fi/LAN via WebSocket sync. Guest confirmation/receipt emails send automatically whenever internet is available.

### 2. Hosila IMS (`Hosila IMS/`)
Dedicated offline inventory control for central stores, hotel kitchens, bars, and hospitality warehouses, built with **Tauri v2**, **Rust (`hosila-core`)**, **React**, and **SQLite**.

- **Smart Unit Conversions:** Buy in bulk crates, bags, or cartons and issue in single bottles, tins, or kilos without decimal confusion (e.g., `76 Bottles` → `3 Crates + 4 Bottles`).
- **Weighted Average Stock Valuation:** Exact stock value recalculates automatically on every delivery using integer unit/currency arithmetic.
- **Departments & Protein Control:** Organizes Kitchen, Bar, Housekeeping, and high-value Protein items cleanly across Weekly Stock Sheets and purchasing lists.
- **Market Excel Import & Review:** Imports buyer `.xlsx` market spreadsheets directly offline, flagging sudden price jumps, unit mix-ups, and total mismatches for storekeeper sign-off before updating stock balances.
- **Signed Collections & Over-Issue Guard:** Blocks issuing more stock than exists on the shelf and tracks returnable trays and crates with collector/storekeeper sign-off.

### 3. Hosila POS (`Hosila POS/`)
Dedicated offline point-of-sale software for independent restaurants, bars, lounges, and retail supermarkets—built with **Tauri v2**, **Rust**, **SQLite (WAL)**, **React 19**, and **Tailwind CSS v4** (keeping a clear boundary from Hosila PMS's integrated hotel dining module).

- **Three Built-In Modes:** Select **Restaurant / Bar**, **Retail / Supermarket**, or **Hybrid** during first-run setup (switchable anytime in Settings).
- **Restaurant & Bar Service:** Touch-optimized Drinks/Food split-pane ordering, waiter assignment, Quick Sales, round-by-round Open Tabs, Transfer/Merge/Split bills, Manager-PIN voids, and 80mm kitchen/bar dockets.
- **Retail & Supermarket Checkout:** Global USB/Bluetooth barcode scanning, multi-pack pricing, weighed EAN-13 stickers & TSPL/ZPL/80mm label printing, `F3` Price Check, `F8`/`F9` Hold & Recall, `F12` Pay, and RJ11 cash drawer kick.
- **Multi-Lane Store LAN:** Host PC shares SQLite catalog, sales, and its single `hosila-pos` license with Client Lane PCs over LAN/Wi-Fi, while each lane prints locally and tracks its own shift/float.

### 4. Hosila Website (`Hosila Website/`)
The official public site live at **[hosila.com](https://hosila.com)**, hosted on Vercel with Windows installers distributed via Vercel Blob.

- **Pure Vanilla Base Stack:** Semantic HTML5, Vanilla CSS, and Vanilla JS ES modules for instant first paint and full crawler/SEO compatibility (`/robots.txt`, `/sitemap.xml`, `/releases/rss.xml`, JSON-LD).
- **Interactive Hero Stage:** Live Three.js beveled 3D emblem and vector capsule field reacting to cursor motion on desktop and device gyroscope tilt on mobile, with dark theme default and Light/Dark switching.
- **Markdown Releases & Starlight Docs:** Release notes synced from `releases-md/*.md` and searchable documentation compiled from `docs-starlight/`.

### 5. Hosila Keygen (`Hosila Keygen/` & `hosila-keygen-mobile/`)
Internal offline **Ed25519 (`HSL1`)** licensing tools used exclusively by authorized Hosila administrators to issue machine-bound commercial activation keys (`HSLA-XXXX-XXXX-XXXX`). Issued keys verify **100% offline** inside Hosila PMS, Hosila IMS, and Hosila POS using the embedded public key.

> **Security Note:** All private signing keys (`*.pem`, `*.key`), environment secrets, databases (`*.db`), and built binaries (`*.exe`) are excluded via `.gitignore` and never stored in this repository.

---

## Repository Structure

```text
Hosila Suite/
├── Hosila PMS/            # Hotel PMS (React + Vite + Express + SQLite + C# Windows installer)
├── Hosila IMS/            # Inventory Management (Tauri v2 + Rust hosila-core + React + SQLite)
├── Hosila POS/            # Point of Sale (Tauri v2 + Rust + SQLite + React 19 + Multi-Lane LAN)
├── Hosila Keygen/         # Internal desktop Ed25519 offline license generator
├── hosila-keygen-mobile/  # Private mobile admin keygen PWA (Vercel Serverless Functions)
├── Hosila Website/        # Public static website (Vanilla HTML/CSS/JS + Three.js + GSAP + Starlight)
├── PRODUCTION_BUILD.md    # End-to-end build, .exe packaging, Vercel & Blob deployment runbook
└── design.md              # Hosila visual design constitution
```

For build, Windows `.exe` packaging, verification, and Vercel deployment instructions, see [`PRODUCTION_BUILD.md`](./PRODUCTION_BUILD.md).

---

## Sales, Licensing & Support

- **Website & Trial Downloads:** [https://hosila.com/downloads](https://hosila.com/downloads)
- **Contact Form:** [https://hosila.com/contact](https://hosila.com/contact)
- **Email:** [Hosilateam@gmail.com](mailto:Hosilateam@gmail.com)
