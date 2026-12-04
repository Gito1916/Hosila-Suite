---
product: "hosila-pms"
productLabel: "Hosila PMS"
version: "1.1.0"
publishedAt: "2026-12-04"
channel: "stable"
fileName: "Hosila-PMS-Setup.exe"
downloadUrl: "/api/download/hosila-pms"
summary: "Adds Restaurant & Room Sales breakdowns in Finance, bulk CSV/Excel restaurant menu import, item codes & serving units, staff password recovery, Wi-Fi sync pause controls, and sharper Light & Dark typography."
highlights:
  - "Dedicated Finance Sales tab with itemized Restaurant Sales and Room Sales reports, sorting, search, and Excel export"
  - "Bulk Restaurant Menu Import from CSV, Excel, or Google Sheets with downloadable template and live validation"
  - "Self-service Management & Accountant password reset plus Host PC password recovery"
  - "Higher-contrast typography, Guest Directory column sorting, Wi-Fi sync pause, and System Tray server controls"
breakingChanges: false
---

### Upgrade Note
- **Safe Non-Destructive Upgrade (`v1.0.0` → `v1.1.0`):** Running `Hosila-PMS-Setup.exe` on a PC with an existing `v1.0.0` installation automatically enters Upgrade Mode—creating an automatic ZIP backup before updating and preserving all rooms, guests, stays, bills, menu items, staff accounts, accounting ledgers, and license records.

### Added
- **Finance Sales Tab (`Restaurant Sales` & `Room Sales`):** Added a dedicated **Sales** tab inside **Finance** breaking down **Restaurant Sales** (Item Code, Item, Serving Unit, Unit Price, Units Sold, Total Amount) and **Room Sales** (Room, Category / Rack Rate, Rate Sold, Room-Nights Sold, Total Sales) for any date range, with clickable column sorting, quick search, and clean print or Excel export.
- **Bulk Restaurant Menu Import (CSV / Excel / Google Sheets):** Added **Import Menu (CSV)** in **Settings → Restaurant Menu** with a downloadable CSV template, spreadsheet copy-paste or file upload, live row preview, and Skip or Update handling for duplicate items.
- **Menu Item Codes & Serving Units:** Added **Item Code** and **Unit / Measure** (`Portion`, `Bottle`, `Can`, `Shot`, `Glass`, `Plate`, `Bowl`, `Cup`, `Pack`, `Slice`, `Whole`, `Jug`, `Carafe`) across menu items and dining order records.
- **Admin & Staff Password Reset + Host PC Recovery:** Added **Reset Password / Change Password** in **Settings → Staff & Shifts** for Management and Accountant accounts, plus a **Forgot admin or staff password?** recovery flow on the Sign-In screen using the Host PC recovery key (`host-recovery-key.txt`).
- **Show / Hide Password Toggle:** Added a password visibility eye toggle across Sign-In, Initial Setup, Host Recovery, Add Staff, and Reset Password screens.
- **Pause Property Wi-Fi Sync & Local Server Controls:** Added a **Sync Active / Paused** toggle and **Stop / Start Local Server** controls in **Settings** and the Windows System Tray menu.

### Changed & Improved
- **Higher-Contrast, Easier-to-Read Typography:** Sharper primary and secondary text contrast across both **Light Mode** and **Dark Mode**—including labels, table headers, badges, and input placeholders.
- **Guest Directory Column Sorting:** Click any column header (**Guest Name**, **Contact**, **Document ID**, **Stays**, **Lifetime Spend**) to sort guests ascending or descending across pages and lodging date filters.
- **Structured Table Printing & Excel Export:** Printing or exporting to Excel (`.xlsx`) from **Guest Directory** or **Finance → Sales** outputs a clean table matching your active search filter, sort order, and totals.

### Fixed
- **Reliable Single-Instance Startup:** Prevented duplicate background server launches when reopening Hosila PMS or waking the Host PC from sleep, ensuring clean startup, stop, and restart lifecycle behavior.
