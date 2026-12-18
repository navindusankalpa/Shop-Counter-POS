import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';

// Made-up shop and products, used only for the README screenshots.
const PRODUCTS: readonly {
  readonly name: string;
  readonly barcode: string;
  readonly unit: string;
  readonly cost: string;
  readonly price: string;
  readonly stock: string;
  readonly lowStock: string;
}[] = [
  { name: 'Samba Rice 5kg', barcode: '4790001000011', unit: 'pcs', cost: '1150', price: '1290', stock: '40', lowStock: '10' },
  { name: 'Red Raw Rice 5kg', barcode: '4790001000028', unit: 'pcs', cost: '980', price: '1100', stock: '35', lowStock: '10' },
  { name: 'Mysore Dhal 1kg', barcode: '4790001000035', unit: 'pcs', cost: '330', price: '380', stock: '60', lowStock: '15' },
  { name: 'White Sugar 1kg', barcode: '4790001000042', unit: 'pcs', cost: '255', price: '290', stock: '8', lowStock: '12' },
  { name: 'Ceylon Black Tea 400g', barcode: '4790001000059', unit: 'pcs', cost: '880', price: '990', stock: '25', lowStock: '6' },
  { name: 'Marie Biscuits 400g', barcode: '4790001000066', unit: 'pcs', cost: '300', price: '350', stock: '48', lowStock: '12' },
  { name: 'Chocolate Cream Biscuits 200g', barcode: '4790001000073', unit: 'pcs', cost: '215', price: '250', stock: '36', lowStock: '10' },
  { name: 'Cream Cracker Biscuits 490g', barcode: '4790001000080', unit: 'pcs', cost: '470', price: '540', stock: '30', lowStock: '8' },
  { name: 'Bath Soap 100g', barcode: '4790001000097', unit: 'pcs', cost: '135', price: '160', stock: '72', lowStock: '20' },
  { name: 'Coconut Oil 750ml', barcode: '4790001000103', unit: 'pcs', cost: '720', price: '820', stock: '5', lowStock: '8' },
  { name: 'Full Cream Milk Powder 400g', barcode: '4790001000110', unit: 'pcs', cost: '1080', price: '1200', stock: '22', lowStock: '6' },
  { name: 'Big Onions', barcode: '4790001000127', unit: 'Kg', cost: '280', price: '340', stock: '45', lowStock: '10' },
];

// Each sale: barcode and quantity pairs.
const SALES: readonly (readonly [string, string])[][] = [
  [['4790001000011', '1'], ['4790001000035', '2'], ['4790001000059', '1']],
  [['4790001000066', '3'], ['4790001000097', '4']],
  [['4790001000028', '1'], ['4790001000127', '2'], ['4790001000042', '2']],
  [['4790001000110', '1'], ['4790001000073', '2']],
  [['4790001000080', '1'], ['4790001000059', '1'], ['4790001000097', '2']],
  [['4790001000011', '1'], ['4790001000066', '2']],
];

const OUT_DIR = path.resolve('screenshots');

async function shot(window: Page, name: string): Promise<void> {
  await window.waitForTimeout(600);
  await window.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
}

test('captures the README screenshots', async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-shots-'));
  const dataDir = path.join(runRoot, 'data');
  fs.mkdirSync(dataDir);

  // A local stand-in for a network receipt printer, so sales show "Receipt printed".
  const printer = net.createServer((socket) => {
    socket.on('data', () => undefined);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => printer.listen(0, '127.0.0.1', () => resolve()));
  const printerPort = (printer.address() as net.AddressInfo).port;

  const app = await electron.launch({
    args: [path.resolve('.')],
    env: { ...process.env, SHOPCOUNTER_DATA_DIR: dataDir },
  });

  try {
    const window = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize(1440, 900);
      win?.center();
    });

    // Owner and shop.
    await window.getByLabel('Owner name', { exact: true }).fill('Kasun Bandara');
    await window.getByLabel('Username', { exact: true }).fill('kasun');
    await window.getByLabel('Password', { exact: true }).fill('demo owner password');
    await window.getByLabel('Confirm password', { exact: true }).fill('demo owner password');
    await window.getByLabel('PIN', { exact: true }).fill('246810');
    await window.getByLabel('Confirm PIN', { exact: true }).fill('246810');
    await window.getByLabel('Shop name', { exact: true }).fill('Lanka Mart');
    await window.getByLabel('Address line 1', { exact: true }).fill('45 Peradeniya Road');
    await window.getByLabel('Address line 2', { exact: true }).fill('Kandy');
    await window.getByLabel('Telephone 1', { exact: true }).fill('081 200 0000');
    await window.getByLabel('Receipt footer', { exact: true }).fill('Thank you, come again');
    await window.getByRole('button', { name: 'Create shop account' }).click();
    await window.getByRole('checkbox').check();
    await window.getByRole('button', { name: 'Continue to sign in' }).click();
    await window.getByLabel('Username', { exact: true }).fill('kasun');
    await window.getByLabel('Password', { exact: true }).fill('demo owner password');
    await window.getByRole('button', { name: 'Sign in' }).click();
    await expect(window.getByRole('heading', { name: 'Welcome, Kasun Bandara' })).toBeVisible();

    // Products: imported from CSV, then stock received.
    await window.getByRole('button', { name: 'Inventory', exact: true }).click();
    await window.getByRole('button', { name: 'Import CSV' }).click();
    let dialog = window.getByRole('dialog');
    const csv = [
      'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active',
      ...PRODUCTS.map(
        (product) =>
          `${product.name},,${product.barcode},Groceries,${product.unit},${product.cost},${product.price},taxable,${product.lowStock},yes`,
      ),
    ].join('\n');
    await dialog.getByLabel('CSV text', { exact: true }).fill(csv);
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await dialog.getByRole('button', { name: 'Import products' }).click();
    await expect(window.getByText(`Imported ${PRODUCTS.length} product(s).`)).toBeVisible();

    await window.getByRole('button', { name: 'Receive stock' }).click();
    dialog = window.getByRole('dialog');
    for (const product of PRODUCTS) {
      await dialog.getByLabel('Product', { exact: true }).fill(product.barcode);
      await dialog.getByLabel('Product', { exact: true }).press('Enter');
      await expect(dialog.getByText(`Barcode ${product.barcode}`)).toBeVisible();
      await dialog.getByLabel('Quantity', { exact: true }).fill(product.stock);
      await dialog.getByLabel('Unit cost (Rs.)', { exact: true }).fill(product.cost);
      await dialog.getByRole('button', { name: 'Add line' }).click();
    }
    await dialog.getByRole('button', { name: 'Save receipt' }).click();
    await expect(window.getByText(`Stock received for ${PRODUCTS.length} product(s).`)).toBeVisible();

    // Printer and business day.
    await window.getByRole('button', { name: 'Printer', exact: true }).click();
    await window.getByLabel('Connection type', { exact: true }).selectOption({ label: 'Network printer (IP address)' });
    await window.getByLabel('Network address', { exact: true }).fill('127.0.0.1');
    await window.getByLabel('Port', { exact: true }).fill(String(printerPort));
    await window.getByRole('button', { name: 'Save printer settings' }).click();
    await expect(window.getByText('Printer settings saved.')).toBeVisible();
    await window.getByRole('button', { name: 'Day', exact: true }).click();
    await window.getByLabel('Opening cash (Rs.)', { exact: true }).fill('10000.00');
    await window.getByRole('button', { name: 'Open day' }).click();
    await expect(window.getByText('Business day opened.')).toBeVisible();

    // A few sales, paid in cash.
    await window.getByRole('button', { name: 'Billing', exact: true }).click();
    const barcodeField = window.getByLabel('Barcode or product name', { exact: false });
    const quantityField = window.locator('#billing-quantity');
    for (const sale of SALES) {
      for (const [barcode, quantity] of sale) {
        await barcodeField.fill(barcode);
        await barcodeField.press('Enter');
        await expect(quantityField).toBeFocused();
        await quantityField.fill(quantity);
        await quantityField.press('Enter');
        await expect(barcodeField).toBeFocused();
      }
      await window.keyboard.press('F9');
      const payment = window.getByRole('dialog');
      await payment.getByLabel('Cash received (Rs.)', { exact: true }).fill('10000');
      await window.keyboard.press('Enter');
      await expect(window.getByRole('heading', { name: 'Sale complete' })).toBeVisible();
      await window.getByRole('button', { name: 'New sale' }).click();
      await expect(barcodeField).toBeFocused();
    }

    // Billing: a bill in progress with the product suggestions open.
    for (const [barcode, quantity] of [['4790001000011', '1'], ['4790001000059', '2'], ['4790001000127', '1']] as const) {
      await barcodeField.fill(barcode);
      await barcodeField.press('Enter');
      await quantityField.fill(quantity);
      await quantityField.press('Enter');
      await expect(barcodeField).toBeFocused();
    }
    await barcodeField.pressSequentially('bis');
    await expect(window.getByRole('option').first()).toBeVisible();
    await window.keyboard.press('ArrowDown');
    await shot(window, 'billing');
    await window.keyboard.press('Escape');

    // Receipts list and one bill.
    await window.getByRole('button', { name: 'Receipts', exact: true }).click();
    await expect(window.getByRole('button', { name: /^View bill/ }).first()).toBeVisible();
    await shot(window, 'receipts');
    await window.getByRole('button', { name: /^View bill/ }).first().click();
    await expect(window.getByRole('heading', { name: /^Bill B-/ })).toBeVisible();
    await shot(window, 'receipt-detail');
    await window.keyboard.press('Escape');

    // Dashboard and inventory.
    await window.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    await window.waitForTimeout(1500);
    await shot(window, 'dashboard');
    await window.getByRole('button', { name: 'Inventory', exact: true }).click();
    await expect(window.getByRole('cell', { name: /^Samba Rice 5kg/ })).toBeVisible();
    await shot(window, 'inventory');
  } finally {
    await app.close();
    await new Promise<void>((resolve) => printer.close(() => resolve()));
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
});
