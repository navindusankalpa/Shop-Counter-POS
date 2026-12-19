# Shop Counter POS

[![MIT licence](https://img.shields.io/badge/licence-MIT-green)](LICENSE)
[![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6)](#system-requirements)
[![Latest release](https://img.shields.io/github/v/release/navindusankalpa/Shop-Counter-POS?include_prereleases&label=release)](https://github.com/navindusankalpa/Shop-Counter-POS/releases)
[![Downloads](https://img.shields.io/github/downloads/navindusankalpa/Shop-Counter-POS/total)](https://github.com/navindusankalpa/Shop-Counter-POS/releases)

**Free, offline point of sale (POS) software for Windows, made for small shops and retail stores in Sri Lanka.**

Shop Counter POS is a free, open-source billing and inventory system for grocery shops, mini supermarkets, pharmacies, hardware stores, bookshops and other retail counters. It runs on one Windows 10 or 11 PC, works without internet, scans barcodes, prints receipts on a thermal printer, opens the cash drawer and keeps every sale on your own computer. Prices are in Sri Lankan rupees (LKR, Rs.), and VAT can be turned on when your shop needs it.

[Download](https://github.com/navindusankalpa/Shop-Counter-POS/releases) · [Screenshots](#screenshots) · [Features](#features) · [Printer and cash drawer](#receipt-printer-and-cash-drawer) · [Install](#download-and-install) · [User guide](#user-guide) · [FAQ](#frequently-asked-questions) · [Roadmap](#roadmap) · [Support](#contributing-and-support)

![Shop Counter POS billing screen with barcode scanning and product name suggestions](screenshots/billing.png)

---

## At a glance

| | |
|---|---|
| **Price** | Free. Open source under the MIT licence |
| **Runs on** | Windows 10 and Windows 11, 64-bit, one PC |
| **Internet** | Not needed for daily work |
| **Currency** | Sri Lankan rupees (LKR) |
| **Your data** | Stays on your PC. Backups are encrypted |
| **Hardware** | USB barcode scanner, ESC/POS thermal receipt printer (80 mm or 58 mm), cash drawer |
| **Staff** | Owner, Admin and Cashier accounts, each with their own permissions |

## Project status

Version **0.1.1**. All features below are built and covered by automated tests. The app has **not yet been used in a real shop**, and the receipt printer and cash drawer have not yet been tried on real devices (see [Receipt printer and cash drawer](#receipt-printer-and-cash-drawer)). Try it alongside your current system before you rely on it.

---

## Screenshots

| | |
|---|---|
| ![Receipts page listing past bills with bill ID, cashier, total and cancelled status](screenshots/receipts.png) | ![Full bill view with start and finish times, items, payments and change](screenshots/receipt-detail.png) |
| **Receipts:** search every past bill by bill ID, date or time | **Bill details:** items, discounts, payments and who served |
| ![Sales dashboard with net sales, bills, average bill, gross profit and projection](screenshots/dashboard.png) | ![Inventory list with stock levels, prices, costs and low-stock warnings](screenshots/inventory.png) |
| **Dashboard:** today, this week and this month at a glance | **Inventory:** stock, prices and low-stock warnings |

Screenshots use a made-up shop and products.

---

## Features

### Fast billing at the counter
- **Barcode scanning** works straight away. The cursor is always ready in the search box.
- **Search by product name** while you type. Suggestions show the name, barcode, price and stock. Use the Up and Down keys and press Enter to pick one.
- **Quantity, Price and Discount boxes** sit next to the search box, with keyboard shortcuts (F1, F3, F5).
- **Weighed items** (rice, sugar, vegetables) take up to 3 decimal places.
- **Change the selling price** of an item on a bill (Owner and Admin only). The receipt simply shows the new price. Each change is recorded in the Activity log.
- **Item and bill discounts**, with a limit for each cashier. A larger discount needs an Admin or Owner PIN.
- **Cash, card or split payment**, with the change worked out for you.
- **Hold a bill** and come back to it later. Held bills survive a restart.
- The sale is **saved before the receipt prints**, so a printer problem never loses a sale.

### Receipts, returns and tax invoices
- **Receipts page** for every user: the latest 200 bills, with time, bill ID, cashier, total and whether the bill was cancelled (with the reason).
- **Search all past bills** by bill ID, date or time of day.
- **Open any bill** to see when it was started and finished, the cashier, every item, discounts, VAT and payments.
- **Returns** by scanning the barcode on the receipt. Partial returns, cash refunds and a choice to put goods back into stock.
- **A4 tax invoices** once the Owner has confirmed the invoice format with the shop's accountant.

### Products and stock
- Add products with name, receipt name, barcode (or a generated one), category, unit, cost, price, VAT setting and low-stock level.
- **Units** list: Kg, g, mL, L and pcs, and you can add your own (box, bundle, packet).
- **Opening stock** when you add a product. It starts at 0 if you leave it blank.
- **Receive stock** from suppliers. The average cost updates automatically.
- **Stock adjustments** for damage, theft or stock counts, always with a reason.
- **Low-stock warnings** on the dashboard.
- **Import products from a CSV file**, with a preview before anything is saved.

### Business day and cash
- Open the day with the cash in the drawer, record cash paid in or out, and close the day with a note-by-note count.
- The app shows the expected cash and the difference, then prints a day summary and makes a backup.

### Dashboard, reports and exports
- Dashboard for today, this week and this month: net sales, bills, average bill, returns, cash and card, top products and low stock. Each figure is compared with the same point in the previous period.
- Daily, weekly, monthly, product, VAT and stock value reports.
- Export to **CSV**, **PDF** and **Power BI**.
- Gross profit and cost prices are shown only to people allowed to see them.

### Staff, security and backups
- Separate sign-in for each person, a 6-digit PIN to unlock the screen, and an automatic lock after 15 minutes.
- Roles and permissions decide who can sell, give discounts, cancel bills, see reports or change settings.
- **Activity log** of sign-ins, price changes, discounts, returns, settings changes and backups.
- **Encrypted backups** (AES-256-GCM) every business day, with an optional second copy on a USB drive.
- **Updates** download in the background and install only at day close, never in the middle of a sale.

---

## Receipt printer and cash drawer

> **Status: built and tested in software. Not yet tested on a real printer or a real cash drawer.**

Printing and the cash drawer are fully built. Automated tests check the exact commands sent to the printer, the receipt layouts and every connection type against simulated devices. A person has not yet printed on a physical receipt printer or opened a physical cash drawer with the app.

| Feature | Built | Software tests | Real-device test |
|---|---|---|---|
| Receipts, 80 mm and 58 mm paper, with bill barcode | Yes | Passed | Not yet |
| Return slips and day summaries | Yes | Passed | Not yet |
| Windows (USB) printer | Yes | Passed | Not yet |
| Network printer (IP address, port 9100) | Yes | Passed (simulated printer) | Not yet |
| Serial (COM port) printer | Yes | Passed (simulated port) | Not yet |
| **Cash drawer kick** (after a cash sale, or by hand) | Yes | Passed (drawer command checked) | Not yet |
| Paper cut after each receipt | Yes | Passed | Not yet |
| A4 tax invoice through the Windows print dialog | Yes | Layout tested | Not yet |

**What this means for your shop:** test the printer and drawer on your own equipment before you open for business, and keep a receipt book handy until you are happy with them.

**Supported printers:** thermal receipt printers that understand ESC/POS commands, which most do (for example Epson, Bixolon and Xprinter models). The cash drawer connects to the printer's drawer port (RJ11). PDF, XPS, fax and OneNote "printers" are not listed, because they save files instead of printing.

<details>
<summary><b>Printer and cash drawer test checklist</b></summary>

- [ ] 80 mm printer: test page prints, and the barcode on it scans.
- [ ] 58 mm printer: a receipt with a long product name fits the paper.
- [ ] Windows (USB) printer: test page, sale receipt and day summary.
- [ ] Network printer on port 9100: test page, sale receipt and day summary.
- [ ] Serial (COM) printer: test page and sale receipt.
- [ ] Paper is cut after every receipt.
- [ ] Cash drawer opens after a cash sale, and with **Open drawer** on the Printer page.
- [ ] Printer switched off during a sale: the sale is kept, a warning appears, and **Retry** prints it once.
- [ ] Out of paper during a sale: same as above, with no duplicate receipt.
- [ ] A reprint shows COPY on the receipt.
- [ ] Return slip shows the refund and which items were not put back into stock.
- [ ] A4 tax invoice prints clearly, and its barcode scans.

</details>

---

## Download and install

1. Open the [Releases page](https://github.com/navindusankalpa/Shop-Counter-POS/releases) and download `Shop-Counter-POS-Setup-<version>.exe`.
2. Run it. The installer is not code-signed yet, so Windows may show **"Windows protected your PC"**. Click **More info**, then **Run anyway**, but only for a file you downloaded from the official Releases page.
3. Choose where to install it and finish the setup. Administrator rights are not needed.
4. Open **Shop Counter POS** from the desktop or Start menu and follow the first-time setup.

If the Releases page is empty, the first release is still being prepared. You can [build the app from source](#build-from-source) in the meantime.

### System requirements

| | Minimum |
|---|---|
| Operating system | Windows 10 or Windows 11, 64-bit |
| Memory | 4 GB RAM |
| Screen | 1366 x 768 or larger |
| Optional devices | USB barcode scanner, ESC/POS receipt printer, cash drawer |

---

## User guide

Click a topic to open it.

<details>
<summary><b>First-time setup (Owner)</b></summary>

1. Open the app. The **Set up your shop** screen appears.
2. Enter your name, a username, a password (at least 10 characters), a 6-digit PIN and your shop details.
3. Click **Create shop account**. A **recovery code** appears once. Write it down and keep it safe. You need it if you forget your password.
4. Sign in with your username and password.
5. Open **Settings** and check the shop name, address, telephone numbers and receipt footer.
6. Set a **backup passphrase** in Settings (see Backups below). No backups are made until you do.

</details>

<details>
<summary><b>Signing in, locking and signing out</b></summary>

- **Sign in** with your username and password.
- **Lock** keeps your work open and asks for your PIN to come back. The app also locks itself after 15 minutes without use.
- After five wrong PINs, the app makes you wait before the next try.
- **Sign out** at the end of each shift.

</details>

<details>
<summary><b>Opening and closing the day</b></summary>

Billing needs an open business day.

1. Go to **Day**, enter the cash you counted in the drawer, and click **Open day**.
2. During the day, use **Paid in** and **Paid out** for cash that goes into or out of the drawer, with a reason each time.
3. At closing time, click **Close day** and enter how many of each note and coin you have.
4. The app shows the expected cash and any difference. If there is a difference, write a short reason.
5. Click **Close day**. The app makes a backup and prints the day summary.

Closing the day never deletes sales.

</details>

<details>
<summary><b>Billing (selling)</b></summary>

1. **Scan** the item's barcode, or **type part of its name**. A list of matching products appears, showing name, barcode, price and stock.
2. Use **Up** and **Down** to choose a product and press **Enter**, or click it. The cursor moves to **Qty**.
3. Type the quantity and press **Enter** to add the item. For weighed items, type the weight, for example `1.25`.
4. To change the **Price** (Owner and Admin only) press **F3**. To give an item **Discount** press **F5**. Then press **Enter**.
5. To change a quantity already on the bill, click its quantity and type the new value. To remove an item, click its remove button.
6. **F8** gives an item or bill discount. Above your limit, an Admin or the Owner types their PIN to approve it.
7. **F4** holds the bill. Resume it later from the held bills list.
8. **F9** opens payment. Type the cash received, or press F1 to F5 to add a note (Rs. 50 to Rs. 5,000). Choose cash, card or split.
9. Press **Enter** to complete the sale. The sale is saved first, then the receipt prints, then the drawer opens.
10. Click **New sale** for the next customer.

Card payments: run the card on your card machine, then record it as a card payment. The app does not connect to the card machine.

</details>

<details>
<summary><b>Keyboard shortcuts</b></summary>

| Key | On the Billing screen |
|---|---|
| F2 | Go to the barcode / product name box |
| Up / Down | Move through the product suggestions |
| Enter | Choose the product, or add the item to the bill |
| F1 | Go to Quantity |
| F3 | Go to Price |
| F5 | Go to Discount |
| F4 | Hold the bill |
| F8 | Discount for an item or the whole bill |
| F9 | Pay |
| Esc | Cancel the item you are adding, or close a window |

In the payment window, F1 to F5 add Rs. 50, 100, 500, 1,000 and 5,000 notes.

</details>

<details>
<summary><b>Finding past receipts</b></summary>

1. Open **Receipts**. The latest 200 bills are listed, newest first.
2. To find an older bill, enter a **Bill ID** (part of it is enough, for example `000482`), a **date**, a **time range**, or a mix, and click **Search**. The search covers every bill ever made.
3. Click a bill ID to open the full bill: start and finish time, cashier, items, discounts, VAT, payments and change.
4. The **Cancelled** column shows why a bill was cancelled, or `-` if it was not.
5. Click **Show recent** to go back to the latest 200.

</details>

<details>
<summary><b>Returns and exchanges</b></summary>

1. Go to **Returns**. Scan the barcode on the customer's receipt, or type the bill number and click **Find sale**.
2. Enter the quantity being returned for each item, and the reason.
3. Choose whether each item goes **back into stock**. Do not restock damaged goods.
4. Click **Record return and refund**. Refunds are given in cash.
5. Returning every item **cancels** the bill. This needs the permission to cancel sales.
6. Print the return slip if needed.

An exchange is a return followed by a normal sale of the new item.

</details>

<details>
<summary><b>Products and stock</b></summary>

- **Add product**: fill in the name, barcode (or tick **Generate barcode**), category, unit, price and cost.
  - Choose the **unit** from the list, or click **Add new unit** to create your own.
  - Enter the **opening stock** if you already have the item on the shelf. Leave it blank to start at 0.
- **Receive stock**: choose the supplier, find each product by name or barcode, and enter the quantity and unit cost.
- **Adjust stock**: for damage, theft or a stock count. A reason is required.
- **Import CSV**: columns `name, receipt_name, barcode, category, unit, cost, price, vat, low_stock_level, active`. Check the preview, then click **Import products**.

</details>

<details>
<summary><b>Setting up the printer and cash drawer</b></summary>

1. Go to **Printer** and choose how the printer is connected:
   - **Windows printer**: pick it from the list (for USB printers installed in Windows).
   - **Network printer**: enter its IP address and port (usually 9100).
   - **Serial (COM) printer**: enter the COM port and speed shown in Device Manager.
2. Choose the paper width: **80 mm** or **58 mm**.
3. Click **Save printer settings**, then **Print test page**.
4. If you have a cash drawer, turn on the drawer option and click **Open drawer** to test it.

If the printer is off or out of paper, the sale is still saved. Fix the printer and click **Retry**.

</details>

<details>
<summary><b>Dashboard and reports</b></summary>

- **Dashboard** shows today, this week or this month, compared with the same point in the previous period, plus a projection and the main points in plain words.
- **Reports**: daily, weekly (Monday to Sunday), monthly, products, VAT and stock value.
- **Exports**: CSV and PDF for each report, and Power BI files for any date range.
- Every chart has a **Full screen** button. Press **Esc** to return.

</details>

<details>
<summary><b>Backups and restore (Owner)</b></summary>

- In **Settings**, set a **backup passphrase** of at least 12 characters. Write it down. **It cannot be recovered, and backups cannot be opened without it.**
- Backups are made automatically at day close, once each business day and before each update. **Back up now** makes one at any time.
- **Choose second folder** sends a copy of every backup to another place, such as a USB drive.
- **Restore** replaces all current data with a backup. Choose the `.scpbk` file, enter the backup passphrase and the Owner password, and confirm. A safety backup of the current data is made first.

</details>

<details>
<summary><b>Updates (Owner)</b></summary>

- The app checks for updates when it starts and every few hours.
- When an update is ready, the Owner sees a banner: **Install at day close**, **Later** or **Skip this version**.
- Security updates cannot be skipped. Nothing installs while a bill is open.
- If an update fails, the current version keeps working.

</details>

<details>
<summary><b>When something goes wrong</b></summary>

| What you see | What to do |
|---|---|
| The receipt did not print | Check the printer is on and has paper, then click **Retry**. The sale is already saved, so do not sell it again. |
| "Saves a file instead of printing" | A PDF or XPS printer was chosen. Pick your receipt printer on the **Printer** page. |
| The screen is locked | Enter your PIN, or sign out and sign in with your password. |
| The last backup is more than 2 days old | Click **Back up now**, and check the second folder is connected. |
| "Windows protected your PC" | The installer is not signed yet. Check it came from the official Releases page. |
| The app will not open | Restart the PC. If it still fails, the Owner can restore the latest backup. Keep the logs folder for support. |

</details>

---

## Frequently asked questions

### Is Shop Counter POS really free?
Yes. It is free to download, use and share, including in a business, under the MIT licence. There are no subscriptions, user limits or paid features.

### Does it work without internet?
Yes. Billing, stock, reports and backups all work offline. Internet is only used to check for app updates.

### Which shops is it for?
Small and medium retail shops in Sri Lanka with one counter PC: grocery shops, mini supermarkets, pharmacies, hardware stores, bookshops, stationery shops and similar.

### Does it support VAT in Sri Lanka?
Yes. VAT can be turned on in Settings, with prices including or excluding VAT, and VAT-exempt products. Ask your accountant to check the settings and the tax invoice format before you use them. The app is not approved or certified by the Inland Revenue Department.

### Which barcode scanners work?
Any USB barcode scanner that types like a keyboard and sends Enter after each scan. Most scanners work this way.

### Can several computers share the same data?
Not yet. Each installation runs on one PC with its own data.

### Where is my data stored?
On your own PC, in `%LOCALAPPDATA%\ShopCounterPOS`. Nothing is sent anywhere. Uninstalling the app does not delete your data.

---

## Known limitations

- **Printer and cash drawer:** built and tested in software, not yet on real devices.
- **Not yet used in a real shop.** A two-week trial in a shop is planned.
- **Card payments** are recorded by hand. The app does not connect to card machines.
- **One PC only.** There is no network or multi-counter mode yet.
- **The installer is not code-signed**, so Windows shows a warning on install.
- **A lost backup passphrase cannot be recovered.**
- The live database is not encrypted. It is protected by the Windows account. Backups are encrypted.
- English only for now.

---

## Roadmap

Planned next:

- **Signed installer**, so Windows installs the app without a security warning.
- **Customer accounts and loyalty points**, to keep customer records and reward regular customers.

Have an idea? Suggest it in [Discussions](https://github.com/navindusankalpa/Shop-Counter-POS/discussions).

---

## Your data and privacy

- All data stays on your PC. The app does not send sales, products or customer data anywhere.
- Database: `%LOCALAPPDATA%\ShopCounterPOS\data`
- Backups (encrypted `.scpbk` files): `%LOCALAPPDATA%\ShopCounterPOS\backups`
- Logs: `%LOCALAPPDATA%\ShopCounterPOS\logs`
- Staff roles control what each person can do in the app. They cannot protect data from someone who has full control of the Windows account.

---

## Build from source

Requirements: Windows 10 or 11 (64-bit) and Node.js 24 with npm.

```
npm install
npm run dev        # build and run the app
npm test           # unit tests
npm run test:e2e   # end-to-end tests
npm run dist       # build the Windows installer into release/
```

Built with Electron, TypeScript, React, Vite and SQLite.

---

## Contributing and support

- **Found a bug?** Open a [bug report](https://github.com/navindusankalpa/Shop-Counter-POS/issues/new/choose). Say what you did, what you expected and what happened, and include your app version (shown in **About**).
- **Questions and ideas:** ask in [Discussions](https://github.com/navindusankalpa/Shop-Counter-POS/discussions).
- **Want to help with the code?** Read [CONTRIBUTING.md](CONTRIBUTING.md) first.
- **Tried it in your shop?** Your feedback on real printers, cash drawers and scanners is especially welcome.

If Shop Counter POS is useful to you, give the repository a star so other shop owners can find it.

---

## Licence

Shop Counter POS is free software released under the [MIT licence](LICENSE).
Copyright (c) 2026 Navindu Karunarathne.

The software is provided as it is, without warranty. Check its results against your own records until you are confident it suits your shop.

<p align="center">
  <img src="https://img.shields.io/badge/Made%20with-%E2%9D%A4%EF%B8%8F-ff69b4?style=for-the-badge" alt="Made with love">
  <a href="https://github.com/navindusankalpa"><img src="https://img.shields.io/badge/by-Navindu%20Karunarathne-blueviolet?style=for-the-badge" alt="by Navindu"></a>
  <img src="https://img.shields.io/badge/IN-Sri%20Lanka-8D153A?style=for-the-badge" alt="Sri Lankan flag — Sri Lanka">
</p>
