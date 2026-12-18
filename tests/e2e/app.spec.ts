import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

test('sets up the shop, signs in, manages users and settings, locks and signs out', async () => {
  // Backups live beside the data folder, so each run gets its own root and removes it at the end.
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-e2e-'));
  const dataDir = path.join(runRoot, 'data');
  fs.mkdirSync(dataDir);
  const createdBackups: string[] = [];

  // A local TCP server stands in for a network thermal printer and records every byte sent to it.
  const printed: Buffer[] = [];
  const printer = net.createServer((socket) => {
    socket.on('data', (chunk: Buffer) => printed.push(chunk));
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => printer.listen(0, '127.0.0.1', () => resolve()));
  const printerPort = (printer.address() as net.AddressInfo).port;
  const waitForPrint = async (text: string): Promise<void> => {
    const deadline = Date.now() + 15_000;
    while (!Buffer.concat(printed).toString('latin1').includes(text)) {
      if (Date.now() > deadline) {
        throw new Error(`The printer did not receive: ${text}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const app = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      SHOPCOUNTER_DATA_DIR: dataDir,
    },
  });

  try {
    const window = await app.firstWindow();
    const pageErrors: string[] = [];
    window.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(window).toHaveTitle('Shop Counter POS');

    // First run starts on the setup screen.
    await expect(window.getByRole('heading', { name: 'Set up your shop' })).toBeVisible();
    await expect(window.getByText('First-time setup')).toBeVisible();

    const rendererGlobals = await window.evaluate(() => {
      const w = window as unknown as {
        pos?: { getAppStatus?: unknown };
        require?: unknown;
        process?: unknown;
      };
      return {
        api: typeof w.pos?.getAppStatus,
        requireType: typeof w.require,
        processType: typeof w.process,
      };
    });
    expect(rendererGlobals).toEqual({
      api: 'function',
      requireType: 'undefined',
      processType: 'undefined',
    });

    // Create the Owner account and shop details.
    await window.getByLabel('Owner name', { exact: true }).fill('Nimal Perera');
    await window.getByLabel('Username', { exact: true }).fill('nimal');
    await window.getByLabel('Password', { exact: true }).fill('owner password 123');
    await window.getByLabel('Confirm password', { exact: true }).fill('owner password 123');
    await window.getByLabel('PIN', { exact: true }).fill('246810');
    await window.getByLabel('Confirm PIN', { exact: true }).fill('246810');
    await window.getByLabel('Shop name', { exact: true }).fill('Perera Stores');
    await window.getByLabel('Address line 1', { exact: true }).fill('12 Temple Street');
    await window.getByLabel('Address line 2', { exact: true }).fill('Kandy');
    await window.getByLabel('Telephone 1', { exact: true }).fill('081 222 3344');
    await window.getByLabel('Email 1', { exact: true }).fill('shop@example.com');
    await window.getByLabel('Receipt footer', { exact: true }).fill('Thank you');
    await window.getByRole('button', { name: 'Create shop account' }).click();

    // Recovery code is shown once and must be acknowledged.
    await expect(window.getByRole('heading', { name: 'Save your recovery code' })).toBeVisible();
    const recoveryCode = (await window.getByTestId('recovery-code').textContent())?.trim() ?? '';
    expect(recoveryCode).toMatch(
      /^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){4}$/,
    );
    const continueButton = window.getByRole('button', { name: 'Continue to sign in' });
    await expect(continueButton).toBeDisabled();
    await window.getByRole('checkbox').check();
    await continueButton.click();

    // Sign in as the Owner.
    await expect(window.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await window.getByLabel('Username', { exact: true }).fill('nimal');
    await window.getByLabel('Password', { exact: true }).fill('owner password 123');
    await window.getByRole('button', { name: 'Sign in' }).click();
    await expect(window.getByRole('heading', { name: 'Welcome, Nimal Perera' })).toBeVisible();
    await expect(window.getByText('Local database ready')).toBeVisible();
    await expect(window.getByText(/Schema v10/)).toBeVisible();

    // Owner sets the backup passphrase first: backups are not made until one exists.
    await window.getByRole('button', { name: 'Settings' }).click();
    await expect(window.getByRole('heading', { name: 'Shop settings' })).toBeVisible();
    await window.getByLabel('New backup passphrase', { exact: true }).fill('shop passphrase 2026');
    await window.getByLabel('Type it again', { exact: true }).fill('shop passphrase 2026');
    await window.locator('#backup-owner-password').fill('owner password 123');
    await window.getByRole('button', { name: 'Set backup passphrase' }).click();
    await expect(window.getByText('Backup passphrase saved.', { exact: false })).toBeVisible();

    // Owner creates a User through the Users page.
    await window.getByRole('button', { name: 'Users' }).click();
    await expect(window.getByRole('heading', { name: 'Users' })).toBeVisible();
    await window.getByRole('button', { name: 'Add user' }).click();
    const dialog = window.getByRole('dialog');
    await dialog.getByLabel('Full name', { exact: true }).fill('Kamala Silva');
    await dialog.getByLabel('Username', { exact: true }).fill('kamala');
    await dialog.getByLabel('Password', { exact: true }).fill('kamala password 123');
    await dialog.getByLabel('PIN', { exact: true }).fill('135790');
    await dialog.getByRole('button', { name: 'Create user' }).click();
    await expect(window.getByRole('cell', { name: 'Kamala Silva', exact: true })).toBeVisible();
    await expect(window.getByRole('cell', { name: 'kamala', exact: true })).toBeVisible();
    await expect(window.getByRole('cell', { name: '5%', exact: true })).toBeVisible();

    // Inventory: add a category and weighed product, receive stock, adjust and import CSV.
    await window.getByRole('button', { name: 'Inventory', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
    await window.getByRole('button', { name: 'Add product' }).click();
    let invDialog = window.getByRole('dialog');
    await invDialog.getByLabel('Product name', { exact: true }).fill('Basmati Rice 1kg');
    await invDialog.getByRole('button', { name: 'New category' }).click();
    await invDialog.getByLabel('New category name', { exact: true }).fill('Groceries');
    await invDialog.getByRole('button', { name: 'Add category' }).click();
    await expect(invDialog.getByLabel('Category', { exact: true })).not.toHaveValue('');
    await invDialog.getByLabel('Receipt name', { exact: true }).fill('Rice 1kg');
    await invDialog.getByLabel('Barcode', { exact: true }).fill('4791001234567');
    await invDialog.getByRole('button', { name: 'Add new unit' }).click();
    await invDialog.getByLabel('New unit name', { exact: true }).fill('Bundle');
    await invDialog.getByRole('button', { name: 'Add unit' }).click();
    await expect(invDialog.getByLabel('Unit', { exact: true })).toHaveValue('Bundle');
    await invDialog.getByLabel('Unit', { exact: true }).selectOption('Kg');
    await invDialog.getByLabel('Sold by weight', { exact: false }).check();
    await invDialog.getByLabel('Price (Rs.)', { exact: true }).fill('1250');
    await invDialog.getByLabel('Cost (Rs.)', { exact: true }).fill('1000');
    await invDialog.getByLabel('Low-stock level', { exact: true }).fill('1.5');
    await invDialog.getByRole('button', { name: 'Save product' }).click();
    await expect(window.getByText('Product added.')).toBeVisible();
    await expect(window.getByRole('cell', { name: /^Basmati Rice 1kg/ })).toBeVisible();
    await expect(window.getByRole('cell', { name: 'Rs. 1,250.00' })).toBeVisible();

    await window.getByRole('button', { name: 'Receive stock' }).click();
    invDialog = window.getByRole('dialog');
    await invDialog.getByLabel('Product', { exact: true }).fill('4791001234567');
    await invDialog.getByLabel('Product', { exact: true }).press('Enter');
    await expect(invDialog.getByText('Barcode 4791001234567')).toBeVisible();
    await invDialog.getByLabel('Quantity', { exact: true }).fill('2.5');
    await invDialog.getByLabel('Unit cost (Rs.)', { exact: true }).fill('1000');
    await invDialog.getByRole('button', { name: 'Add line' }).click();
    await expect(invDialog.getByRole('cell', { name: 'Rs. 2,500.00' })).toBeVisible();
    await invDialog.getByRole('button', { name: 'Save receipt' }).click();
    await expect(window.getByText('Stock received for 1 product(s).')).toBeVisible();
    await expect(window.getByRole('cell', { name: /2\.5 Kg/ })).toBeVisible();

    await window.getByRole('button', { name: 'Adjust stock', exact: true }).click();
    invDialog = window.getByRole('dialog');
    await invDialog.getByLabel('Product', { exact: true }).fill('basmati');
    await invDialog.getByRole('option', { name: /Basmati Rice 1kg/ }).click();
    await expect(invDialog.getByText('Stock on hand 2.5 Kg')).toBeVisible();
    await invDialog.getByLabel('Quantity change', { exact: true }).fill('-0.5');
    await invDialog.getByLabel('Reason', { exact: true }).fill('Damaged bag');
    await invDialog.getByRole('button', { name: 'Save adjustment' }).click();
    await expect(
      window.getByText('Stock adjusted for Basmati Rice 1kg. New stock: 2 Kg.'),
    ).toBeVisible();
    await expect(window.getByRole('cell', { name: /2 Kg/ })).toBeVisible();

    await window.getByRole('button', { name: 'Import CSV' }).click();
    invDialog = window.getByRole('dialog');
    await invDialog
      .getByLabel('CSV text', { exact: true })
      .fill(
        'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active\n' +
          'Sugar 1kg,,5555,Groceries,pcs,200,260,taxable,3,yes',
      );
    await invDialog.getByRole('button', { name: 'Preview' }).click();
    await expect(invDialog.getByText('1 product ready to import.')).toBeVisible();
    await invDialog.getByRole('button', { name: 'Import products' }).click();
    await expect(window.getByText('Imported 1 product(s).')).toBeVisible();
    await expect(window.getByRole('cell', { name: /^Sugar 1kg/ })).toBeVisible();

    // Billing needs an open business day. Open the day with Rs. 5,000.00 opening cash.
    await window.getByRole('button', { name: 'Day', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Day', exact: true })).toBeVisible();
    await window.getByLabel('Opening cash (Rs.)', { exact: true }).fill('5000.00');
    await window.getByRole('button', { name: 'Open day' }).click();
    await expect(window.getByText('Business day opened.')).toBeVisible();

    // Owner sets up the network printer and sends a test page to the stand-in printer.
    await window.getByRole('button', { name: 'Printer', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Printer', exact: true })).toBeVisible();
    await window.getByLabel('Connection type', { exact: true }).selectOption({
      label: 'Network printer (IP address)',
    });
    await window.getByLabel('Network address', { exact: true }).fill('127.0.0.1');
    await window.getByLabel('Port', { exact: true }).fill(String(printerPort));
    await window.getByRole('button', { name: 'Save printer settings' }).click();
    await expect(window.getByText('Printer settings saved.')).toBeVisible();
    await window.getByRole('button', { name: 'Print test page' }).click();
    await expect(window.getByText('Test page sent.', { exact: false })).toBeVisible();
    await waitForPrint('TEST PRINT');

    // Sell 1 kg of rice by scanning its barcode without clicking the search field.
    await window.getByRole('button', { name: 'Billing', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Billing', exact: true })).toBeVisible();
    const barcodeField = window.getByLabel('Barcode or product name', { exact: false });
    const quantityField = window.getByLabel(/^Quantity/);
    // The barcode field has focus when Billing opens, with no mouse needed.
    await expect(barcodeField).toBeFocused();

    // An unknown barcode shows an error and keeps focus in the barcode field with its text selected.
    await window.keyboard.type('9999999999999');
    await window.keyboard.press('Enter');
    await expect(window.getByRole('alert')).toContainText('No active product matches');
    await expect(barcodeField).toBeFocused();
    await expect(barcodeField).toHaveValue('9999999999999');

    // Typing replaces the selected text. A known barcode moves focus to the quantity, prefilled with 1.
    await window.keyboard.type('4791001234567');
    await window.keyboard.press('Enter');
    await expect(quantityField).toBeFocused();
    await expect(quantityField).toHaveValue('1');

    // Esc cancels the item and returns focus to the barcode field. Nothing is added.
    await window.keyboard.press('Escape');
    await expect(barcodeField).toBeFocused();
    await expect(barcodeField).toHaveValue('');
    await expect(window.getByText('No items yet')).toBeVisible();

    // Scan again; Enter on the quantity adds 1 kg and returns focus to the barcode field.
    await window.keyboard.type('4791001234567');
    await window.keyboard.press('Enter');
    await expect(quantityField).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(barcodeField).toBeFocused();
    await expect(window.getByRole('cell', { name: 'Basmati Rice 1kg', exact: false }).first()).toBeVisible();
    await expect(window.getByText('Subtotal')).toBeVisible();

    // F9 opens payment with the cash field focused. F5 adds Rs. 5,000 and Enter completes the sale.
    await window.keyboard.press('F9');
    const payment = window.getByRole('dialog');
    await expect(payment.getByRole('heading', { name: 'Payment' })).toBeVisible();
    await expect(payment.getByLabel('Cash received (Rs.)', { exact: true })).toBeFocused();
    await window.keyboard.press('F5');
    await expect(payment.getByLabel('Cash received (Rs.)', { exact: true })).toHaveValue('5000.00');
    await expect(payment.getByText('Rs. 3,750.00')).toBeVisible();
    await window.keyboard.press('Enter');
    await expect(window.getByRole('heading', { name: 'Sale complete' })).toBeVisible();
    await expect(window.getByText('B-000001')).toBeVisible();
    await expect(window.getByText('Receipt printed.')).toBeVisible();
    await waitForPrint('Bill: B-000001');
    const receiptCode = ((await window.getByText(/^000001-[2-9A-HJ-KM-NP-Z]{4}$/).textContent()) ?? '').trim();
    expect(receiptCode).toMatch(/^000001-[2-9A-HJ-KM-NP-Z]{4}$/);
    await window.getByRole('button', { name: 'New sale' }).click();
    await expect(barcodeField).toBeFocused();

    // Mouse actions hand focus back to the entry field: add an item by scanning, then remove it with the mouse.
    await window.keyboard.type('4791001234567');
    await window.keyboard.press('Enter');
    await expect(quantityField).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(window.getByRole('cell', { name: 'Basmati Rice 1kg', exact: false }).first()).toBeVisible();
    await window.getByRole('button', { name: 'Remove Basmati Rice 1kg' }).click();
    await expect(window.getByText('No items yet')).toBeVisible();
    await expect(barcodeField).toBeFocused();

    // Receipts: any signed-in user can open them. Search by bill ID, then open the bill and check its start and finish times.
    await window.getByRole('button', { name: 'Receipts', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Receipts', exact: true })).toBeVisible();
    await window.getByLabel('Bill ID', { exact: true }).fill('b-000001');
    await window.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(window.getByRole('button', { name: 'View bill B-000001' })).toBeVisible();
    await window.getByRole('button', { name: 'View bill B-000001' }).click();
    await expect(window.getByRole('heading', { name: 'Bill B-000001' })).toBeVisible();
    await expect(window.getByText('Started', { exact: true })).toBeVisible();
    await expect(window.getByText('Finished', { exact: true })).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('heading', { name: 'Bill B-000001' })).toHaveCount(0);

    // Name search: arrow down to the suggestion and press Enter. F3 moves to Price and F5 to Discount.
    await window.getByRole('button', { name: 'Billing', exact: true }).click();
    await expect(barcodeField).toBeFocused();
    await window.keyboard.type('basmati');
    await expect(window.getByRole('option', { name: /Basmati Rice 1kg/ })).toBeVisible();
    await expect(window.locator('.suggest-name', { hasText: 'Basmati Rice 1kg' })).toBeVisible();
    await window.keyboard.press('ArrowDown');
    await expect(window.getByRole('option', { name: /Basmati Rice 1kg/ })).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Enter');
    await expect(quantityField).toBeFocused();
    await quantityField.fill('2');
    await window.keyboard.press('F3');
    const priceField = window.getByLabel(/^Price/);
    await expect(priceField).toBeFocused();
    await priceField.fill('1200');
    await window.keyboard.press('F5');
    const discountField = window.getByLabel(/^Discount/);
    await expect(discountField).toBeFocused();
    await discountField.fill('50');
    await discountField.press('Enter');
    await expect(window.getByRole('status').filter({ hasText: 'with Rs. 50.00 off.' })).toBeVisible();
    await expect(window.getByText('Rs. 1,200.00', { exact: true }).first()).toBeVisible();
    await expect(window.getByText(/Item discount .*Rs\. 50\.00/)).toBeVisible();
    await window.getByRole('button', { name: 'Remove Basmati Rice 1kg' }).click();
    await expect(window.getByText('No items yet')).toBeVisible();
    // Returns: a wrong receipt barcode is refused, the real one finds the bill, and the rice goes back to stock for cash.
    await window.getByRole('button', { name: 'Returns', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Returns', exact: true })).toBeVisible();
    const returnSearch = window.getByLabel('Receipt barcode or bill number', { exact: true });
    await expect(returnSearch).toBeFocused();
    await returnSearch.fill('000001-ZZZZ');
    await window.getByRole('button', { name: 'Find sale' }).click();
    await expect(window.getByRole('alert').filter({ hasText: 'does not match' })).toBeVisible();
    await returnSearch.fill(receiptCode);
    await window.getByRole('button', { name: 'Find sale' }).click();
    await expect(window.getByRole('heading', { name: 'Sale B-000001' })).toBeVisible();
    await window.getByLabel('Return quantity for Basmati Rice 1kg', { exact: true }).fill('1');
    await expect(window.getByText('Returning every item cancels this bill.')).toBeVisible();
    await window.getByLabel('Reason for the return', { exact: true }).fill('Wrong item');
    await window.getByRole('button', { name: /Record return and refund Rs\. 1,250\.00/ }).click();
    await expect(
      window.getByText('Return R-000001 recorded. Cash refund Rs. 1,250.00. The bill is now cancelled.'),
    ).toBeVisible();
    await window.getByRole('button', { name: 'Print return slip' }).click();
    await expect(window.getByText('Return slip sent to the printer.')).toBeVisible();
    await waitForPrint('Return: R-000001');

    // Close the day with a note-by-note count. Opening 5,000.00 + cash sale 1,250.00 - cash refund 1,250.00.
    await window.getByRole('button', { name: 'Day', exact: true }).click();
    await expect(window.getByText('Rs. 5,000.00').first()).toBeVisible();
    await window.getByRole('button', { name: 'Close day' }).click();
    const closeDialog = window.getByRole('dialog');
    await closeDialog.getByLabel('Count of Rs. 5,000', { exact: true }).fill('1');
    await expect(closeDialog.getByText('Rs. 5,000.00').first()).toBeVisible();
    await closeDialog.getByRole('button', { name: 'Close day', exact: true }).click();
    await expect(window.getByText(/Verified backup saved to/)).toBeVisible();
    const backupNotice = (await window.getByText(/Verified backup saved to/).textContent()) ?? '';
    const backupPath = backupNotice.replace('Verified backup saved to ', '').trim();
    if (backupPath.length > 0) {
      createdBackups.push(backupPath);
    }
    await expect(window.getByRole('heading', { name: /Last closed day/ })).toBeVisible();
    await expect(window.getByText('Day summary printed.')).toBeVisible();
    await waitForPrint('DAY SUMMARY');
    await waitForPrint('Cash refunds');

    // Owner edits shop details and turns on VAT.
    await window.getByRole('button', { name: 'Settings' }).click();
    await expect(window.getByRole('heading', { name: 'Shop settings' })).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Updates' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Check for update' })).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Backups' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Back up now' })).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Restore a backup' })).toBeVisible();
    await expect(window.getByLabel('Shop name', { exact: true })).toHaveValue('Perera Stores');
    await window.getByLabel('Receipt footer', { exact: true }).fill('Come again');
    await window.getByRole('button', { name: 'Save shop details' }).click();
    await expect(window.getByText('Shop details saved.')).toBeVisible();

    await window.getByLabel('VAT enabled', { exact: true }).check();
    await window.getByLabel('VAT rate (%)', { exact: true }).fill('18');
    await window.getByLabel('TIN', { exact: true }).fill('123456789');
    await window.getByLabel('Branch code', { exact: true }).fill('BR01');
    await window.getByRole('button', { name: 'Save VAT settings' }).click();
    await expect(window.getByText('VAT settings saved.')).toBeVisible();

    // Dashboard and reports: the charts draw, the Owner sees gross profit, and no page errors occur.
    await window.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    await expect(window.getByRole('img', { name: 'Today against the same time yesterday, by hour' })).toBeVisible();
    await expect(window.getByRole('heading', { name: 'What stands out' })).toBeVisible();
    await expect(window.getByRole('img', { name: 'Cash and card split after refunds' })).toBeVisible();
    await expect(window.getByText('Gross profit', { exact: true })).toBeVisible();

    await window.getByRole('button', { name: 'Reports', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
    await expect(window.getByRole('img', { name: 'Sales by hour' })).toBeVisible();
    await window.getByRole('button', { name: 'Full screen' }).first().click();
    await expect(window.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Dashboard', exact: true })).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('button', { name: 'Exit full screen' })).toHaveCount(0);

    await window.getByRole('button', { name: 'Products', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Product report' })).toBeVisible();
    await window.getByRole('button', { name: 'Stock', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Stock report' })).toBeVisible();
    await expect(window.getByRole('img', { name: 'Stock value by product' })).toBeVisible();
    expect(pageErrors).toEqual([]);

    // Activity log shows what happened.
    await window.getByRole('button', { name: 'Activity log' }).click();
    await expect(window.getByRole('heading', { name: 'Activity log' })).toBeVisible();
    await expect(window.getByRole('cell', { name: 'Shop details changed', exact: true })).toBeVisible();
    await expect(window.getByRole('cell', { name: 'VAT settings changed', exact: true })).toBeVisible();
    await expect(window.getByRole('cell', { name: 'User created', exact: true })).toBeVisible();

    // About page: free to use, licence and copyright are shown, and the copyright stays in the sidebar.
    await window.getByRole('button', { name: 'About', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'About Shop Counter POS' })).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Free to use' })).toBeVisible();
    await expect(window.getByText('© 2026 Shop Counter POS contributors').first()).toBeVisible();

    // Lock with the topbar button, refuse a wrong PIN, unlock with the right one.
    await window.getByRole('button', { name: 'Lock' }).click();
    await expect(window.getByRole('heading', { name: 'Session locked' })).toBeVisible();
    await window.getByLabel('PIN', { exact: true }).fill('000000');
    await window.getByRole('button', { name: 'Unlock' }).click();
    await expect(window.getByRole('alert')).toContainText('Incorrect PIN.');
    await window.getByLabel('PIN', { exact: true }).fill('246810');
    await window.getByRole('button', { name: 'Unlock' }).click();
    await expect(window.getByRole('heading', { name: 'Welcome, Nimal Perera' })).toBeVisible();

    // Sign out and sign in as the User; privileged navigation is disabled.
    await window.getByRole('button', { name: 'Sign out' }).click();
    await expect(window.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await window.getByLabel('Username', { exact: true }).fill('kamala');
    await window.getByLabel('Password', { exact: true }).fill('kamala password 123');
    await window.getByRole('button', { name: 'Sign in' }).click();
    await expect(window.getByRole('heading', { name: 'Welcome, Kamala Silva' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Returns', exact: true })).toBeEnabled();
    await expect(window.getByRole('button', { name: 'Billing', exact: true })).toBeEnabled();
    await expect(window.getByRole('button', { name: 'Day', exact: true })).toBeEnabled();
    await expect(window.getByRole('button', { name: 'Inventory', exact: true })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Users' })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Settings' })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Printer', exact: true })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Activity log' })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Dashboard', exact: true })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Reports', exact: true })).toBeDisabled();
    await expect(window.getByRole('button', { name: 'Lock' })).toBeVisible();

    expect(fs.existsSync(path.join(dataDir, 'shop.db'))).toBe(true);
  } finally {
    printer.close();
    await app.close();
    fs.rmSync(runRoot, { recursive: true, force: true });
    for (const backupPath of createdBackups) {
      fs.rmSync(backupPath, { force: true });
    }
  }
});
