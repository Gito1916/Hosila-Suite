---
title: Multi-Lane LAN & Printers
description: Connect multiple checkout lanes over store Wi-Fi or Ethernet and configure 80mm receipt printers, label printers, and cash drawers.
---

Run one main counter till or connect multiple checkout lanes over your store's local network—completely offline, with **one Hosila POS license** covering the Host PC and its connected lanes.

## 1. Setting Up the Host PC

1. Install and activate **Hosila POS** on your main till computer (the **Host PC**).
2. Open **Settings → Network & Lanes** and enable the **Multi-Lane Host Server**.
3. Note your Host PC's local network address (e.g. `http://192.168.1.50:4782`) and **6-digit pairing code**.

## 2. Connecting Secondary Checkout Lanes

1. Install **Hosila POS** on each additional checkout PC.
2. On the first launch screen, click **Connect as Lane** (no second license needed—Client Lanes share the Host PC's license automatically).
3. Enter the Host PC address, 6-digit pairing code, and lane name (e.g. `Lane 2`), then click **Test Connection** and **Connect Checkout Lane**.
4. Each lane tracks its own shifts, cash float, and sales totals independently while sharing one live product catalog and stock balance.

## 3. Receipt Printers, Label Printers & Cash Drawers

- **80mm Thermal Receipt Printers:** Connect via USB (Windows printer) or Network LAN (`IP:9100`). On Client Lanes, receipts and kitchen/bar tickets print directly to each lane's own local USB printer.
- **Cash Drawers:** Standard RJ11 cash drawers connected to your 80mm thermal printer open automatically on cash sales or via the drawer kick button.
- **Barcode Label Printers:** Print item barcodes and weighed produce labels on dedicated **TSPL/ZPL** sticker printers or directly on your **80mm** receipt roll.
