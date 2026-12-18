import type { Role } from '../shared/auth';

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  user: 'User',
};

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Colombo',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** Formats a UTC ISO timestamp as DD/MM/YYYY and 2:35 PM in Sri Lanka time. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${DATE_FORMAT.format(date)} ${TIME_FORMAT.format(date)}`;
}

export const ACTION_LABELS: Readonly<Record<string, string>> = {
  'auth.setup': 'Shop set up',
  'auth.sign_in': 'Signed in',
  'auth.sign_in_failed': 'Sign-in failed',
  'auth.locked': 'Session locked',
  'auth.unlocked': 'Session unlocked',
  'auth.unlock_failed': 'PIN unlock failed',
  'auth.signed_out': 'Signed out',
  'auth.password_reset': 'Owner password reset',
  'auth.password_reset_failed': 'Password reset failed',
  'settings.shop_updated': 'Shop details changed',
  'settings.tax_updated': 'VAT settings changed',
  'user.created': 'User created',
  'user.updated': 'User changed',
  'category.created': 'Category created',
  'supplier.created': 'Supplier created',
  'product.created': 'Product added',
  'product.updated': 'Product changed',
  'stock.received': 'Stock received',
  'stock.adjusted': 'Stock adjusted',
  'products.imported': 'Products imported',
  'sale.completed': 'Sale completed',
  'bill.held': 'Bill held',
  'bill.resumed': 'Bill resumed',
  'bill.discarded': 'Bill discarded',
  'discount.approved': 'Discount approved',
  'discount.approval_failed': 'Discount approval failed',
  'day.opened': 'Business day opened',
  'day.closed': 'Business day closed',
  'cash.paid_in': 'Cash paid in',
  'cash.paid_out': 'Cash paid out',
  'printer.settings_changed': 'Printer settings changed',
  'printer.test_printed': 'Test page printed',
  'receipt.printed': 'Receipt printed',
  'receipt.print_failed': 'Receipt did not print',
  'drawer.opened': 'Cash drawer opened',
  'drawer.open_failed': 'Cash drawer did not open',
  'day.summary_printed': 'Day summary printed',
  'return.created': 'Return recorded',
  'return.slip_printed': 'Return slip printed',
  'sale.cancelled': 'Bill cancelled by return',
  'price.changed': 'Price changed on a bill',
  'sale.manual_lookup': 'Sale found without barcode check',
  'tax_invoice.issued': 'Tax invoice issued',
  'tax_invoice.printed': 'Tax invoice printed',
  'tax_invoice.format_confirmed': 'Tax invoice format confirmed',
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}
