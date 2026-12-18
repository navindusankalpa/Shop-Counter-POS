import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AuthUser } from '../shared/auth';
import type {
  BillingState,
  BillLineView,
  BillView,
  HeldBillItem,
  HeldBillSummary,
  PaymentInput,
  SaleResult,
  SellableProduct,
} from '../shared/billing';
import {
  calculateBill,
  formatCents,
  formatQuantity,
  lineTotalCents,
  parseQuantity,
  parseRupeesToCents,
  percentOfCents,
  type VatPriceMode,
} from '../shared/money';
import { bpsToPercent, percentToBps } from '../shared/shop';

interface ProductInfo {
  readonly id: number;
  readonly name: string;
  readonly receiptName: string;
  readonly barcode: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly priceCents: number;
  readonly vatExempt: boolean;
  readonly stockThousandths: number;
  readonly active: boolean;
}

type DialogState =
  | { readonly kind: 'discount' }
  | { readonly kind: 'payment' }
  | { readonly kind: 'hold' }
  | { readonly kind: 'held' }
  | { readonly kind: 'complete'; readonly sale: SaleResult }
  | null;

/** Cash denominations added to the cash received with F1 to F5 in the payment dialog. */
const QUICK_CASH: readonly { readonly key: string; readonly cents: number; readonly label: string }[] = [
  { key: 'F1', cents: 5_000, label: 'Rs. 50' },
  { key: 'F2', cents: 10_000, label: 'Rs. 100' },
  { key: 'F3', cents: 50_000, label: 'Rs. 500' },
  { key: 'F4', cents: 100_000, label: 'Rs. 1,000' },
  { key: 'F5', cents: 500_000, label: 'Rs. 5,000' },
];

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sale-${Date.now()}-${Math.floor(Math.random() * 1_000_000_000)}`;
}

function centsToRupeeText(cents: number): string {
  const whole = Math.floor(cents / 100);
  const fraction = cents % 100;
  return `${whole}.${String(fraction).padStart(2, '0')}`;
}

function isEditableTarget(element: Element | null): boolean {
  if (element === null) {
    return false;
  }
  const tag = element.tagName;
  return (
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (element as HTMLElement).isContentEditable
  );
}

function actorDiscountLimit(actor: AuthUser): number {
  if (actor.role === 'owner') {
    return 100;
  }
  return actor.permissions.includes('sales.discount') ? (actor.discountLimitPercent ?? 0) : 0;
}

function productsFromBill(
  bill: BillView | null,
  current: Record<number, ProductInfo>,
): Record<number, ProductInfo> {
  if (bill === null) {
    return current;
  }
  const next: Record<number, ProductInfo> = { ...current };
  for (const line of bill.lines) {
    const existing = next[line.productId];
    next[line.productId] = {
      id: line.productId,
      name: line.name,
      receiptName: line.receiptName,
      barcode: existing?.barcode ?? '',
      unit: line.unit,
      weighed: line.weighed,
      priceCents: line.listPriceCents,
      vatExempt: line.vatExempt,
      stockThousandths: line.stockThousandths,
      active: line.active,
    };
  }
  return next;
}

function itemsFromBill(bill: BillView | null): HeldBillItem[] {
  if (bill === null) {
    return [];
  }
  return bill.lines.map((line) => ({
    productId: line.productId,
    quantityThousandths: line.quantityThousandths,
    itemDiscountCents: line.itemDiscountCents,
    ...(line.listPriceOverridden ? { unitPriceCents: line.listPriceCents } : {}),
  }));
}

function productFromLookup(product: SellableProduct): ProductInfo {
  return {
    id: product.id,
    name: product.name,
    receiptName: product.receiptName,
    barcode: product.barcode,
    unit: product.unit,
    weighed: product.weighed,
    priceCents: product.priceCents,
    vatExempt: product.vatExempt,
    stockThousandths: product.stockThousandths,
    active: true,
  };
}

function BillingError({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss?: () => void;
}): React.JSX.Element {
  return (
    <div className="alert alert-error" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        error
      </span>
      <span className="alert-text">{message}</span>
      {onDismiss !== undefined && (
        <button type="button" className="btn-icon" aria-label="Dismiss message" onClick={onDismiss}>
          <span className="material-symbols-outlined" aria-hidden="true">
            close
          </span>
        </button>
      )}
    </div>
  );
}

function BillingSuccess({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-success" role="status">
      <span className="material-symbols-outlined" aria-hidden="true">
        check_circle
      </span>
      <span>{message}</span>
    </div>
  );
}

function BillingWarning({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-warning" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        warning
      </span>
      <span>{message}</span>
    </div>
  );
}

function QuantityInput({
  line,
  onCommit,
  onError,
  onDone,
}: {
  readonly line: BillLineView;
  readonly onCommit: (quantityThousandths: number) => void;
  readonly onError: (message: string) => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [value, setValue] = useState(formatQuantity(line.quantityThousandths));
  const committedRef = useRef<number | null>(null);

  useEffect(() => {
    setValue(formatQuantity(line.quantityThousandths));
    committedRef.current = null;
  }, [line.quantityThousandths]);

  function commit(): void {
    const parsed = parseQuantity(value, line.weighed);
    if (parsed === null || parsed <= 0) {
      onError(
        line.weighed
          ? 'Enter a quantity more than 0 with up to 3 decimals.'
          : 'Enter a whole quantity more than 0.',
      );
      setValue(formatQuantity(line.quantityThousandths));
      return;
    }
    if (parsed === line.quantityThousandths || parsed === committedRef.current) {
      return;
    }
    committedRef.current = parsed;
    onCommit(parsed);
  }

  return (
    <input
      className="input qty-input"
      aria-label={`Quantity for ${line.name}`}
      inputMode={line.weighed ? 'decimal' : 'numeric'}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
          onDone();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setValue(formatQuantity(line.quantityThousandths));
          onDone();
        }
      }}
    />
  );
}

const SUGGESTION_LIMIT = 10;

export function BillingPage({ actor }: { readonly actor: AuthUser }): React.JSX.Element {
  const [state, setState] = useState<BillingState | null>(null);
  const [items, setItems] = useState<HeldBillItem[]>([]);
  const [billDiscountCents, setBillDiscountCents] = useState(0);
  const [products, setProducts] = useState<Record<number, ProductInfo>>({});
  const [approvalPin, setApprovalPin] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [barcodeText, setBarcodeText] = useState('');
  const [quantityText, setQuantityText] = useState('');
  const [pending, setPending] = useState<SellableProduct | null>(null);
  const [searching, setSearching] = useState(false);
  const [lookupResults, setLookupResults] = useState<SellableProduct[]>([]);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [priceText, setPriceText] = useState('');
  const [discountText, setDiscountText] = useState('');
  const barcodeRef = useRef<HTMLInputElement | null>(null);
  const quantityRef = useRef<HTMLInputElement | null>(null);
  const priceRef = useRef<HTMLInputElement | null>(null);
  const discountRef = useRef<HTMLInputElement | null>(null);
  const canChangePrice = actor.role === 'owner' || actor.role === 'admin';
  const canGiveDiscount = actor.role === 'owner' || actor.permissions.includes('sales.discount');
  const visibleSuggestions = lookupResults.slice(0, SUGGESTION_LIMIT);
  const saveSeqRef = useRef(0);
  const dialogWasOpenRef = useRef(false);

  const focusBarcode = (): void => {
    const element = barcodeRef.current;
    if (element !== null) {
      element.focus();
      element.select();
    }
  };

  const focusQuantity = (): void => {
    const element = quantityRef.current;
    if (element !== null) {
      element.focus();
      element.select();
    }
  };

  const restoreEntryFocus = (): void => {
    if (pending !== null) {
      focusQuantity();
    } else {
      focusBarcode();
    }
  };

  const resetEntry = (): void => {
    setPending(null);
    setQuantityText('');
    setPriceText('');
    setDiscountText('');
    setBarcodeText('');
    setLookupResults([]);
    setHighlightIndex(-1);
  };

  const applyLoadedState = useCallback((next: BillingState): void => {
    setState(next);
    setItems(itemsFromBill(next.bill));
    setBillDiscountCents(next.bill?.billDiscountCents ?? 0);
    setProducts((current) => productsFromBill(next.bill, current));
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.billingGetState();
      if (result.ok) {
        applyLoadedState(result.data);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, [applyLoadedState]);

  useEffect(() => {
    void load();
  }, [load]);

  // Suggestions for the barcode box while the cashier types a name. A scanner's
  // digits also match here, but Enter on a barcode still selects the exact product.
  useEffect(() => {
    const query = barcodeText.trim();
    if (query.length < 2 || pending !== null) {
      setLookupResults([]);
      setHighlightIndex(-1);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      window.pos
        .billingLookupProducts({ query })
        .then((result) => {
          if (!active) {
            return;
          }
          setLookupResults(result.ok ? result.data : []);
          setHighlightIndex(-1);
        })
        .catch(() => {
          if (active) {
            setLookupResults([]);
          }
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [barcodeText, pending]);

  useEffect(() => {
    if (highlightIndex >= 0) {
      document
        .getElementById(`billing-suggestion-${highlightIndex}`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex]);

  // Moving the quantity focus happens after render so the box is ready to select.
  useEffect(() => {
    if (pending !== null) {
      quantityRef.current?.focus();
      quantityRef.current?.select();
    }
  }, [pending]);

  // When any dialog closes, return focus to the entry field the counter is working in.
  useEffect(() => {
    const open = dialog !== null;
    if (dialogWasOpenRef.current && !open) {
      if (pending !== null) {
        focusQuantity();
      } else {
        focusBarcode();
      }
    }
    dialogWasOpenRef.current = open;
  }, [dialog, pending]);

  const persist = useCallback(
    async (nextItems: HeldBillItem[], nextBillDiscount: number): Promise<void> => {
      const seq = saveSeqRef.current + 1;
      saveSeqRef.current = seq;
      setSaving(true);
      try {
        const result = await window.pos.billingSaveOpenBill({
          items: nextItems,
          billDiscountCents: nextBillDiscount,
        });
        if (saveSeqRef.current !== seq) {
          return;
        }
        if (result.ok) {
          setState(result.data);
        } else {
          setActionError(result.error.message);
        }
      } catch {
        if (saveSeqRef.current === seq) {
          setActionError('The secure connection to the app is unavailable. Please try again.');
        }
      } finally {
        if (saveSeqRef.current === seq) {
          setSaving(false);
        }
      }
    },
    [],
  );

  const updateItems = useCallback(
    (nextItems: HeldBillItem[], nextBillDiscount: number = billDiscountCents): void => {
      setItems(nextItems);
      setBillDiscountCents(nextBillDiscount);
      setActionError(null);
      setNotice(null);
      void persist(nextItems, nextBillDiscount);
    },
    [billDiscountCents, persist],
  );

  function selectPending(product: SellableProduct): void {
    setActionError(null);
    setNotice(null);
    setProducts((current) => ({ ...current, [product.id]: productFromLookup(product) }));
    setLookupResults([]);
    setHighlightIndex(-1);
    setBarcodeText('');
    setQuantityText('1');
    const onBill = items.find((item) => item.productId === product.id);
    setPriceText(centsToRupeeText(onBill?.unitPriceCents ?? product.priceCents));
    setDiscountText('');
    setPending(product);
  }

  function cancelPending(): void {
    resetEntry();
    setActionError(null);
    focusBarcode();
  }

  function commitPending(): void {
    if (pending === null) {
      focusBarcode();
      return;
    }
    const quantity = parseQuantity(quantityText, pending.weighed);
    if (quantity === null || quantity <= 0) {
      setActionError(
        pending.weighed
          ? 'Enter a quantity more than 0, with up to 3 decimals.'
          : 'Enter a whole quantity more than 0.',
      );
      focusQuantity();
      return;
    }
    const existing = items.find((item) => item.productId === pending.id);
    const shownPriceCents = existing?.unitPriceCents ?? pending.priceCents;
    let unitPriceCents: number | undefined;
    if (priceText.trim() !== '') {
      const parsedPrice = parseRupeesToCents(priceText);
      if (parsedPrice === null || parsedPrice <= 0) {
        setActionError('Enter a price more than 0, for example 1250.00.');
        priceRef.current?.focus();
        return;
      }
      if (parsedPrice !== shownPriceCents) {
        if (existing !== undefined) {
          setActionError(
            `${pending.name} is already on the bill at ${formatCents(shownPriceCents)}. Remove it first to sell it at another price.`,
          );
          priceRef.current?.focus();
          return;
        }
        unitPriceCents = parsedPrice;
      }
    }
    let itemDiscountCents = 0;
    if (discountText.trim() !== '') {
      const parsedDiscount = parseRupeesToCents(discountText);
      if (parsedDiscount === null) {
        setActionError('Enter a discount in rupees, for example 50.00.');
        discountRef.current?.focus();
        return;
      }
      itemDiscountCents = parsedDiscount;
    }
    const grossCents = lineTotalCents(unitPriceCents ?? pending.priceCents, quantity);
    if (itemDiscountCents > grossCents) {
      setActionError(`The discount cannot be more than the ${formatCents(grossCents)} for these items.`);
      discountRef.current?.focus();
      return;
    }
    const nextItems: HeldBillItem[] = existing
      ? items.map((item) =>
          item.productId === pending.id
            ? {
                ...item,
                quantityThousandths: item.quantityThousandths + quantity,
                itemDiscountCents: item.itemDiscountCents + itemDiscountCents,
              }
            : item,
        )
      : [
          ...items,
          {
            productId: pending.id,
            quantityThousandths: quantity,
            itemDiscountCents,
            ...(unitPriceCents === undefined ? {} : { unitPriceCents }),
          },
        ];    setProducts((current) => ({ ...current, [pending.id]: productFromLookup(pending) }));
    // Adding or changing lines can invalidate a previous discount approval.
    setApprovalPin('');
    updateItems(nextItems);
    setNotice(
      itemDiscountCents > 0
        ? `${pending.name} × ${formatQuantity(quantity)} added with ${formatCents(itemDiscountCents)} off.`
        : `${pending.name} × ${formatQuantity(quantity)} added.`,
    );
    resetEntry();
    focusBarcode();
  }

  async function lookupBarcode(query: string): Promise<void> {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setActionError('Type or scan a barcode, or type part of a product name.');
      focusBarcode();
      return;
    }
    setSearching(true);
    setActionError(null);
    try {
      const result = await window.pos.billingLookupProducts({ query: trimmed });
      if (!result.ok) {
        setActionError(result.error.message);
        focusBarcode();
        return;
      }
      const matches = result.data;
      if (matches.length === 0) {
        setLookupResults([]);
        setActionError(`No active product matches "${trimmed}". Check the barcode and try again.`);
        focusBarcode();
        return;
      }
      const exact = matches.find((product) => product.barcode === trimmed);
      const chosen = exact ?? (matches.length === 1 ? matches[0] : undefined);
      if (chosen !== undefined) {
        selectPending(chosen);
        return;
      }
      setLookupResults(matches);
      setActionError(`${matches.length} products match. Pick one from the list or type more of the name.`);
      focusBarcode();
    } catch {
      setActionError('The secure connection to the app is unavailable. Please try again.');
      focusBarcode();
    } finally {
      setSearching(false);
    }
  }

  const openDialog = useCallback((next: DialogState): void => {
    setActionError(null);
    setNotice(null);
    setDialog(next);
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (dialog !== null) {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (dialog.kind !== 'payment' || !saving) {
            setDialog(null);
          }
        }
        return;
      }

      if (event.key === 'F2') {
        event.preventDefault();
        focusBarcode();
        return;
      }
      if (event.key === 'F4') {
        event.preventDefault();
        if (items.length > 0) {
          openDialog({ kind: 'hold' });
        } else {
          setActionError('Add at least one product before holding a bill.');
        }
        return;
      }
      if (event.key === 'F1' || event.key === 'F3' || event.key === 'F5') {
        event.preventDefault();
        if (pending === null) {
          setActionError('Scan or type a product first, then press F1, F3 or F5.');
          return;
        }
        const target =
          event.key === 'F1'
            ? quantityRef.current
            : event.key === 'F3'
              ? priceRef.current
              : discountRef.current;
        target?.focus();
        target?.select();
        return;
      }
      if (event.key === 'F8') {
        event.preventDefault();
        if (items.length > 0) {
          openDialog({ kind: 'discount' });
        } else {
          setActionError('Add at least one product before giving a discount.');
        }
        return;
      }
      if (event.key === 'F9') {
        event.preventDefault();
        if (!state?.dayOpen) {
          setActionError('Open the business day before taking payment.');
        } else if (state.bill === null) {
          setActionError('Add at least one product before taking payment.');
        } else {
          openDialog({ kind: 'payment' });
        }
        return;
      }

      // A printable key pressed while a button or the page has focus goes to the
      // barcode field, so a scanner still works after a mouse or touchpad click.
      if (
        !isEditableTarget(document.activeElement) &&
        event.key.length === 1 &&
        event.key !== ' ' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setBarcodeText((current) => current + event.key);
        barcodeRef.current?.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dialog, items.length, openDialog, pending, saving, state]);

  function dismissError(): void {
    setActionError(null);
    restoreEntryFocus();
  }

  async function handleHold(label: string): Promise<string | null> {
    try {
      const result = await window.pos.billingHoldBill({ label });
      if (!result.ok) {
        return result.error.message;
      }
      saveSeqRef.current += 1;
      setSaving(false);
      applyLoadedState(result.data);
      setApprovalPin('');
      resetEntry();
      setDialog(null);
      setNotice('Bill held. The counter is ready for the next sale.');
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleResume(heldBillId: number): Promise<string | null> {
    try {
      const result = await window.pos.billingResumeHeldBill({ heldBillId });
      if (!result.ok) {
        return result.error.message;
      }
      saveSeqRef.current += 1;
      setSaving(false);
      applyLoadedState(result.data);
      setApprovalPin('');
      resetEntry();
      setDialog(null);
      setNotice('Held bill resumed.');
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleDiscardOpen(): Promise<void> {
    setActionError(null);
    setNotice(null);
    try {
      const result = await window.pos.billingDiscardOpenBill();
      if (!result.ok) {
        setActionError(result.error.message);
        focusBarcode();
        return;
      }
      saveSeqRef.current += 1;
      setSaving(false);
      const fresh = await window.pos.billingGetState();
      if (fresh.ok) {
        applyLoadedState(fresh.data);
      } else {
        setItems([]);
        setBillDiscountCents(0);
        setState((current) => (current ? { ...current, bill: null } : current));
      }
      setApprovalPin('');
      resetEntry();
      if (result.data.discarded) {
        setNotice('Bill cancelled.');
      }
      focusBarcode();
    } catch {
      setActionError('The secure connection to the app is unavailable. Please try again.');
      focusBarcode();
    }
  }

  async function handleSubmitSale(payments: readonly PaymentInput[]): Promise<string | null> {
    try {
      const result = await window.pos.billingCreateSale({
        clientRequestId: newRequestId(),
        items,
        billDiscountCents,
        payments: [...payments],
        ...(approvalPin.length === 6 ? { discountApprovalPin: approvalPin } : {}),
      });
      if (!result.ok) {
        return result.error.message;
      }
      saveSeqRef.current += 1;
      setSaving(false);
      setItems([]);
      setBillDiscountCents(0);
      setApprovalPin('');
      resetEntry();
      setNotice(null);
      setState((current) =>
        current
          ? { bill: null, dayOpen: current.dayOpen, heldBillsCount: current.heldBillsCount }
          : current,
      );
      const fresh = await window.pos.billingGetState();
      if (fresh.ok) {
        setState(fresh.data);
      }
      setDialog({ kind: 'complete', sale: result.data });
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  const bill = state?.bill ?? null;
  const dayOpen = state?.dayOpen ?? false;
  const heldBillsCount = state?.heldBillsCount ?? 0;
  const lines = bill?.lines ?? [];
  const totalUnitsThousandths = lines.reduce((sum, line) => sum + line.quantityThousandths, 0);

  const discountDialog = useMemo(() => {
    if (dialog?.kind !== 'discount') {
      return null;
    }
    return (
      <DiscountDialog
        items={items}
        billDiscountCents={billDiscountCents}
        products={products}
        vat={
          bill
            ? { enabled: bill.vatEnabled, rateBps: bill.vatRateBps, priceMode: bill.vatPriceMode }
            : { enabled: false, rateBps: 0, priceMode: 'inclusive' as VatPriceMode }
        }
        actorLimit={actorDiscountLimit(actor)}
        initialPin={approvalPin}
        onClose={() => setDialog(null)}
        onApply={(nextItems, nextBillDiscount, requiredPin) => {
          setApprovalPin(requiredPin);
          updateItems(nextItems, nextBillDiscount);
          setDialog(null);
        }}
      />
    );
  }, [actor, approvalPin, bill, billDiscountCents, dialog, items, products, updateItems]);

  return (
    <div className="page billing-page">
      <div className="page-header">
        <div>
          <h1>Billing</h1>
          <p>
            Scan or type a barcode and press Enter, enter the quantity, then press Enter to add it.
            The mouse works everywhere too.
          </p>
        </div>
        <div className="billing-header-actions">
          <span
            className={dayOpen ? 'status-badge status-badge-active' : 'status-badge status-badge-disabled'}
          >
            {dayOpen ? 'Day open' : 'Day closed'}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => openDialog({ kind: 'held' })}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              receipt_long
            </span>
            Held bills ({heldBillsCount})
          </button>
        </div>
      </div>

      {!dayOpen && state !== null && (
        <BillingWarning message="The business day is closed. Open the Day screen before taking payment." />
      )}
      {actionError !== null && <BillingError message={actionError} onDismiss={dismissError} />}
      {notice !== null && <BillingSuccess message={notice} />}

      {loadError !== null ? (
        <div className="card">
          <BillingError message={loadError} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      ) : state === null ? (
        <div className="card">
          <p className="card-lead">Loading the counter…</p>
        </div>
      ) : (
        <div className="billing-layout">
          <section className="card billing-main" aria-label="Current bill">
            <div className="scan-row">
              <div className="field scan-field suggest-wrap">
                <label htmlFor="billing-barcode">Barcode or product name (F2)</label>
                <input
                  id="billing-barcode"
                  ref={barcodeRef}
                  className="input"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  role="combobox"
                  aria-expanded={lookupResults.length > 0}
                  aria-controls="billing-suggestions"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    highlightIndex >= 0 ? `billing-suggestion-${highlightIndex}` : undefined
                  }
                  placeholder="Scan a barcode, or type a product name"
                  value={barcodeText}
                  onChange={(event) => setBarcodeText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' && lookupResults.length > 0) {
                      event.preventDefault();
                      setHighlightIndex((current) =>
                        Math.min(current + 1, visibleSuggestions.length - 1),
                      );
                    } else if (event.key === 'ArrowUp' && lookupResults.length > 0) {
                      event.preventDefault();
                      setHighlightIndex((current) => Math.max(current - 1, -1));
                    } else if (event.key === 'Enter') {
                      event.preventDefault();
                      const highlighted = visibleSuggestions[highlightIndex];
                      if (highlightIndex >= 0 && highlighted !== undefined) {
                        selectPending(highlighted);
                      } else {
                        void lookupBarcode(barcodeText);
                      }
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setBarcodeText('');
                      setLookupResults([]);
                      setHighlightIndex(-1);
                    }
                  }}
                />
                {visibleSuggestions.length > 0 && (
                  <ul
                    id="billing-suggestions"
                    className="suggest-list"
                    role="listbox"
                    aria-label="Matching products"
                  >
                    {visibleSuggestions.map((product, index) => (
                      <li
                        key={product.id}
                        id={`billing-suggestion-${index}`}
                        role="option"
                        aria-selected={index === highlightIndex}
                        className={`suggest-item${index === highlightIndex ? ' is-active' : ''}`}
                        onMouseEnter={() => setHighlightIndex(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectPending(product)}
                      >
                        <span className="suggest-name">{product.name}</span>
                        <span className="suggest-meta">
                          <span className="suggest-barcode">
                            {product.barcode !== '' ? product.barcode : 'No barcode'}
                          </span>
                          <span className="suggest-stock">
                            Stock {formatQuantity(product.stockThousandths)} {product.unit}
                          </span>
                          <span className="suggest-price">{formatCents(product.priceCents)}</span>
                        </span>
                      </li>
                    ))}
                    {lookupResults.length > SUGGESTION_LIMIT && (
                      <li className="suggest-more" role="presentation">
                        Showing the first {SUGGESTION_LIMIT} of {lookupResults.length}. Type more of the
                        name to narrow the list.
                      </li>
                    )}
                  </ul>
                )}
              </div>
              <div className="field qty-field">
                <label htmlFor="billing-quantity">Qty · F1</label>
                <input
                  id="billing-quantity"
                  aria-label="Quantity (F1)"
                  ref={quantityRef}
                  className="input"
                  autoComplete="off"
                  inputMode={pending?.weighed ? 'decimal' : 'numeric'}
                  placeholder="Qty"
                  readOnly={pending === null}
                  value={quantityText}
                  onChange={(event) => setQuantityText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitPending();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelPending();
                    }
                  }}
                />
              </div>
              <div className="field qty-field">
                <label htmlFor="billing-price">Price · F3</label>
                <input
                  id="billing-price"
                  aria-label="Price in rupees (F3)"
                  ref={priceRef}
                  className="input price-input"
                  autoComplete="off"
                  inputMode="decimal"
                  placeholder="Price"
                  readOnly={pending === null || !canChangePrice}
                  value={priceText}
                  onChange={(event) => setPriceText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitPending();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelPending();
                    }
                  }}
                />
              </div>
              <div className="field qty-field">
                <label htmlFor="billing-discount">Disc · F5</label>
                <input
                  id="billing-discount"
                  aria-label="Discount in rupees (F5)"
                  ref={discountRef}
                  className="input price-input"
                  autoComplete="off"
                  inputMode="decimal"
                  placeholder="0.00"
                  readOnly={pending === null || !canGiveDiscount}
                  value={discountText}
                  onChange={(event) => setDiscountText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitPending();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelPending();
                    }
                  }}
                />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-compact"
                aria-label="Add item"
                disabled={pending === null}
                onClick={commitPending}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  add
                </span>
                Add
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                disabled={searching || barcodeText.trim().length === 0}
                onClick={() => void lookupBarcode(barcodeText)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  search
                </span>
                {searching ? 'Finding…' : 'Find'}
              </button>
            </div>

            {pending !== null && (
              <div className="pending-item" role="status">
                <span>
                  <strong>{pending.name}</strong> · {formatCents(pending.priceCents)} per {pending.unit} ·
                  Stock {formatQuantity(pending.stockThousandths)} {pending.unit}
                </span>
                <span className="cell-sub">
                  Enter the quantity and press Enter to add. Esc cancels.
                </span>
                <button type="button" className="btn-link" onClick={cancelPending}>
                  Cancel item
                </button>
              </div>
            )}

            {lines.length === 0 ? (
              <div className="empty-state billing-empty">
                <span className="material-symbols-outlined" aria-hidden="true">
                  barcode_scanner
                </span>
                <h2 className="section-title">No items yet</h2>
                <p className="card-lead">
                  Scan a barcode, or type a name and press Enter, to start the bill.
                </p>
              </div>
            ) : (
              <div className="table-wrap billing-table-wrap">
                <table className="line-table billing-lines">
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col">Qty</th>
                      <th scope="col">Unit price</th>
                      <th scope="col">Amount</th>
                      <th scope="col" aria-label="Remove" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.productId}>
                        <td>
                          <span className="line-name">{line.name}</span>
                          <span className="cell-sub">
                            {line.unit}
                            {line.weighed ? ' · weighed' : ''}
                            {line.vatExempt ? ' · VAT exempt' : ''}
                            {!line.active ? ' · inactive' : ''}
                          </span>
                          {line.stockThousandths < line.quantityThousandths && (
                            <span className="cell-sub stock-negative">
                              Only {formatQuantity(line.stockThousandths)} {line.unit} in stock
                            </span>
                          )}
                        </td>
                        <td>
                          <QuantityInput
                            line={line}
                            onError={setActionError}
                            onDone={restoreEntryFocus}
                            onCommit={(quantityThousandths) => {
                              setApprovalPin('');
                              updateItems(
                                items.map((item) =>
                                  item.productId === line.productId
                                    ? { ...item, quantityThousandths }
                                    : item,
                                ),
                              );
                            }}
                          />
                        </td>
                        <td>
                          {line.itemDiscountCents > 0 && (
                            <span className="cell-sub strikethrough">
                              {formatCents(line.listPriceCents)}
                            </span>
                          )}
                          <span>{formatCents(line.listPriceCents)}</span>
                          {line.itemDiscountCents > 0 && (
                            <span className="cell-sub">
                              Item discount −{formatCents(line.itemDiscountCents)}
                            </span>
                          )}
                        </td>
                        <td className="line-amount">{formatCents(line.totalCents)}</td>
                        <td>
                          <button
                            type="button"
                            className="btn-icon"
                            aria-label={`Remove ${line.name}`}
                            onClick={() => {
                              setApprovalPin('');
                              updateItems(items.filter((item) => item.productId !== line.productId));
                              restoreEntryFocus();
                            }}
                          >
                            <span className="material-symbols-outlined" aria-hidden="true">
                              close
                            </span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <aside className="card bill-summary" aria-label="Bill summary">
            <h2 className="section-title">Bill summary</h2>
            {bill === null ? (
              <p className="card-lead">Add items to see the bill total.</p>
            ) : (
              <>
                <p className="card-lead">
                  {lines.length} {lines.length === 1 ? 'line' : 'lines'},{' '}
                  {formatQuantity(totalUnitsThousandths)} units
                </p>
                <div className="summary-rows">
                  <div className="summary-row">
                    <span>Subtotal</span>
                    <span>{formatCents(bill.grossCents)}</span>
                  </div>
                  {bill.itemDiscountTotalCents > 0 && (
                    <div className="summary-row">
                      <span>Item discounts</span>
                      <span>−{formatCents(bill.itemDiscountTotalCents)}</span>
                    </div>
                  )}
                  {bill.billDiscountCents > 0 && (
                    <div className="summary-row">
                      <span>Bill discount</span>
                      <span>−{formatCents(bill.billDiscountCents)}</span>
                    </div>
                  )}
                  {bill.vatEnabled && bill.vatPriceMode === 'exclusive' && (
                    <div className="summary-row">
                      <span>VAT {bpsToPercent(bill.vatRateBps)}%</span>
                      <span>{formatCents(bill.vatCents)}</span>
                    </div>
                  )}
                  <div className="summary-row summary-total">
                    <span>Total</span>
                    <span>{formatCents(bill.totalCents)}</span>
                  </div>
                  {bill.vatEnabled && (
                    <div className="summary-vat">
                      {bill.vatPriceMode === 'inclusive'
                        ? `Includes VAT ${bpsToPercent(bill.vatRateBps)}%: ${formatCents(bill.vatCents)}`
                        : `VAT ${bpsToPercent(bill.vatRateBps)}% added: ${formatCents(bill.vatCents)}`}
                      <span className="cell-sub">
                        Value excluding VAT {formatCents(bill.valueExcludingVatCents)}
                      </span>
                    </div>
                  )}
                </div>
                {approvalPin.length === 6 && (
                  <p className="hint approval-note">
                    <span className="material-symbols-outlined inline-icon" aria-hidden="true">
                      lock
                    </span>{' '}
                    Discount approval PIN entered. It will be checked when the sale is completed.
                  </p>
                )}
                {saving && <p className="hint">Saving bill…</p>}
              </>
            )}

            <div className="summary-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={lines.length === 0}
                onClick={() => openDialog({ kind: 'hold' })}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  pause_circle
                </span>
                Hold bill (F4)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={lines.length === 0}
                onClick={() => openDialog({ kind: 'discount' })}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  percent
                </span>
                Discount (F8)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={lines.length === 0}
                onClick={() => void handleDiscardOpen()}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  delete
                </span>
                Cancel bill
              </button>
              <button
                type="button"
                className="btn btn-primary btn-pay"
                disabled={lines.length === 0 || !dayOpen || saving}
                onClick={() => openDialog({ kind: 'payment' })}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  payments
                </span>
                Pay (F9) · {bill ? formatCents(bill.totalCents) : 'Rs. 0.00'}
              </button>
            </div>
          </aside>
        </div>
      )}

      {discountDialog}

      {dialog?.kind === 'hold' && (
        <HoldBillDialog defaultLabel="" onClose={() => setDialog(null)} onHold={handleHold} />
      )}

      {dialog?.kind === 'held' && (
        <HeldBillsDialog
          onClose={() => setDialog(null)}
          onResume={handleResume}
          onChanged={() => {
            void load();
          }}
        />
      )}

      {dialog?.kind === 'payment' && bill !== null && (
        <PaymentDialog
          totalCents={bill.totalCents}
          onClose={() => setDialog(null)}
          onSubmit={handleSubmitSale}
        />
      )}

      {dialog?.kind === 'complete' && (
        <SaleCompleteDialog sale={dialog.sale} onNewSale={() => setDialog(null)} />
      )}
    </div>
  );
}

interface DiscountDialogProps {
  readonly items: readonly HeldBillItem[];
  readonly billDiscountCents: number;
  readonly products: Readonly<Record<number, ProductInfo>>;
  readonly vat: {
    readonly enabled: boolean;
    readonly rateBps: number;
    readonly priceMode: VatPriceMode;
  };
  readonly actorLimit: number;
  readonly initialPin: string;
  readonly onClose: () => void;
  readonly onApply: (items: HeldBillItem[], billDiscountCents: number, requiredPin: string) => void;
}

interface DiscountPreview {
  readonly items: HeldBillItem[];
  readonly billDiscountCents: number;
  readonly discountTotalCents: number;
  readonly grossCents: number;
  readonly newTotalCents: number;
  readonly needsApproval: boolean;
}

function DiscountDialog({
  items,
  billDiscountCents,
  products,
  vat,
  actorLimit,
  initialPin,
  onClose,
  onApply,
}: DiscountDialogProps): React.JSX.Element {
  const [scope, setScope] = useState<'item' | 'bill'>('bill');
  const [productId, setProductId] = useState<number>(items[0]?.productId ?? 0);
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [value, setValue] = useState('');
  const [pin, setPin] = useState(initialPin);
  const [error, setError] = useState<string | null>(null);

  const selectedItem = items.find((item) => item.productId === productId) ?? items[0];

  function previewResult(): DiscountPreview | { readonly error: string } {
    if (items.length === 0) {
      return { error: 'There are no items on this bill.' };
    }
    const productLines = items.map((item) => {
      const product = products[item.productId];
      return {
        productId: item.productId,
        listPriceCents: product?.priceCents ?? 0,
        quantityThousandths: item.quantityThousandths,
        itemDiscountCents: item.itemDiscountCents,
        vatExempt: product?.vatExempt ?? false,
      };
    });
    let baseCents: number;
    if (scope === 'item') {
      if (selectedItem === undefined) {
        return { error: 'Choose an item.' };
      }
      const product = products[selectedItem.productId];
      baseCents = lineTotalCents(product?.priceCents ?? 0, selectedItem.quantityThousandths);
    } else {
      try {
        baseCents = calculateBill({ lines: productLines, billDiscountCents: 0, vat }).netCents;
      } catch {
        return { error: 'The bill could not be calculated. Please try again.' };
      }
    }
    let discountCents: number;
    if (discountType === 'amount') {
      const parsed = parseRupeesToCents(value);
      if (parsed === null || parsed <= 0) {
        return { error: 'Enter a discount amount more than Rs. 0.00.' };
      }
      discountCents = parsed;
    } else {
      const bps = percentToBps(value);
      if (bps === null || bps <= 0 || bps > 10000) {
        return { error: 'Enter a discount percent from 0.01 to 100.' };
      }
      discountCents = bps === 10000 ? baseCents : percentOfCents(baseCents, bps);
    }
    if (discountCents > baseCents) {
      return {
        error:
          scope === 'bill'
            ? 'Bill discount cannot be more than the bill subtotal.'
            : 'Item discount cannot be more than the line total.',
      };
    }
    let nextItems: HeldBillItem[];
    let nextBillDiscount: number;
    if (scope === 'item') {
      nextItems = items.map((item) =>
        item.productId === productId ? { ...item, itemDiscountCents: discountCents } : item,
      );
      nextBillDiscount = billDiscountCents;
    } else {
      nextItems = [...items];
      nextBillDiscount = discountCents;
    }
    let after;
    try {
      after = calculateBill({
        lines: productLines.map((line) => ({
          listPriceCents: line.listPriceCents,
          quantityThousandths: line.quantityThousandths,
          itemDiscountCents:
            nextItems.find((item) => item.productId === line.productId)?.itemDiscountCents ?? 0,
          vatExempt: line.vatExempt,
        })),
        billDiscountCents: nextBillDiscount,
        vat,
      });
    } catch {
      return { error: 'The discount is too large for this bill.' };
    }
    const needsApproval =
      after.discountTotalCents > 0 &&
      actorLimit < 100 &&
      (actorLimit <= 0 ||
        BigInt(after.discountTotalCents) * 100n > BigInt(after.grossCents) * BigInt(actorLimit));
    return {
      items: nextItems,
      billDiscountCents: nextBillDiscount,
      discountTotalCents: after.discountTotalCents,
      grossCents: after.grossCents,
      newTotalCents: after.totalCents,
      needsApproval,
    };
  }

  function handleApply(): void {
    setError(null);
    const preview = previewResult();
    if ('error' in preview) {
      setError(preview.error);
      return;
    }
    if (preview.needsApproval) {
      if (!/^\d{6}$/.test(pin)) {
        setError('This discount is above your limit. Enter a 6-digit Admin or Owner PIN.');
        return;
      }
      onApply(preview.items, preview.billDiscountCents, pin);
    } else {
      onApply(preview.items, preview.billDiscountCents, '');
    }
  }

  const livePreview = value.trim().length > 0 ? previewResult() : null;

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="discount-dialog-title">
        <div className="modal-header">
          <h2 className="section-title" id="discount-dialog-title">
            Discount
          </h2>
          <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        {error !== null && <BillingError message={error} />}
        <div className="form-stack">
          <div className="form-grid-two">
            <fieldset className="radio-fieldset">
              <legend>Apply to</legend>
              <label className="checkbox-row" htmlFor="discount-scope-bill">
                <input
                  id="discount-scope-bill"
                  type="radio"
                  name="discount-scope"
                  checked={scope === 'bill'}
                  onChange={() => setScope('bill')}
                />
                <span>Whole bill</span>
              </label>
              <label className="checkbox-row" htmlFor="discount-scope-item">
                <input
                  id="discount-scope-item"
                  type="radio"
                  name="discount-scope"
                  checked={scope === 'item'}
                  onChange={() => setScope('item')}
                />
                <span>Selected item</span>
              </label>
            </fieldset>
            <div className="field">
              <label htmlFor="discount-item">Item (for item discount)</label>
              <select
                id="discount-item"
                className="input"
                value={selectedItem?.productId ?? 0}
                disabled={scope !== 'item'}
                onChange={(event) => setProductId(Number(event.target.value))}
              >
                {items.map((item) => (
                  <option key={item.productId} value={item.productId}>
                    {products[item.productId]?.name ?? `Product ${item.productId}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <fieldset className="radio-fieldset">
            <legend>Discount type</legend>
            <label className="checkbox-row" htmlFor="discount-type-amount">
              <input
                id="discount-type-amount"
                type="radio"
                name="discount-type"
                checked={discountType === 'amount'}
                onChange={() => setDiscountType('amount')}
              />
              <span>Amount (Rs.)</span>
            </label>
            <label className="checkbox-row" htmlFor="discount-type-percent">
              <input
                id="discount-type-percent"
                type="radio"
                name="discount-type"
                checked={discountType === 'percent'}
                onChange={() => setDiscountType('percent')}
              />
              <span>Percent (%)</span>
            </label>
          </fieldset>
          <div className="field">
            <label htmlFor="discount-value">
              {discountType === 'amount' ? 'Discount amount (Rs.)' : 'Discount percent (%)'}
            </label>
            <input
              id="discount-value"
              className="input"
              inputMode="decimal"
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <span className="hint">
              {scope === 'bill'
                ? 'The bill discount is shared across the lines in proportion to their value.'
                : 'The item discount is taken off that line only.'}
            </span>
          </div>
          <div className="summary-rows discount-preview">
            <div className="summary-row">
              <span>New total</span>
              <span>
                {livePreview !== null && !('error' in livePreview)
                  ? formatCents(livePreview.newTotalCents)
                  : '—'}
              </span>
            </div>
            {livePreview !== null && !('error' in livePreview) && livePreview.needsApproval && (
              <p className="hint approval-note">
                <span className="material-symbols-outlined inline-icon" aria-hidden="true">
                  lock
                </span>{' '}
                Above your {actorLimit}% limit — needs an Admin or Owner PIN.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="discount-pin">Admin PIN (only if above your limit)</label>
            <input
              id="discount-pin"
              className="input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            />
            <span className="hint">
              Your discount limit is {actorLimit}%. A larger discount needs approval from an active
              Admin or the Owner. The PIN is checked when the sale is completed.
            </span>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleApply}>
              Apply discount
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface HoldBillDialogProps {
  readonly defaultLabel: string;
  readonly onClose: () => void;
  readonly onHold: (label: string) => Promise<string | null>;
}

function HoldBillDialog({ defaultLabel, onClose, onHold }: HoldBillDialogProps): React.JSX.Element {
  const [label, setLabel] = useState(defaultLabel);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    const message = await onHold(label);
    if (message !== null) {
      setError(message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-narrow"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hold-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="hold-dialog-title">
            Hold bill
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        {error !== null && <BillingError message={error} />}
        <form className="form-stack" onSubmit={(event) => void submit(event)} noValidate>
          <div className="field">
            <label htmlFor="hold-label">Label (optional)</label>
            <input
              id="hold-label"
              className="input"
              autoFocus
              maxLength={60}
              placeholder="For example: Table 4"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
            <span className="hint">Held bills can be resumed later, even after a lock or restart.</span>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Holding…' : 'Hold bill'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface HeldBillsDialogProps {
  readonly onClose: () => void;
  readonly onResume: (heldBillId: number) => Promise<string | null>;
  readonly onChanged: () => void;
}

function HeldBillsDialog({ onClose, onResume, onChanged }: HeldBillsDialogProps): React.JSX.Element {
  const [bills, setBills] = useState<HeldBillSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadList = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const result = await window.pos.billingListHeldBills();
      if (result.ok) {
        setBills(result.data);
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function resume(heldBillId: number): Promise<void> {
    if (busyId !== null) {
      return;
    }
    setBusyId(heldBillId);
    setError(null);
    const message = await onResume(heldBillId);
    if (message !== null) {
      setError(message);
      setBusyId(null);
    }
  }

  async function remove(heldBillId: number): Promise<void> {
    if (busyId !== null) {
      return;
    }
    setBusyId(heldBillId);
    setError(null);
    try {
      const result = await window.pos.billingDiscardHeldBill({ heldBillId });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      onChanged();
      await loadList();
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="held-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="held-dialog-title">
            Held bills
          </h2>
          <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        {error !== null && <BillingError message={error} />}
        {bills === null ? (
          <p className="card-lead">Loading held bills…</p>
        ) : bills.length === 0 ? (
          <div className="empty-state">
            <span className="material-symbols-outlined" aria-hidden="true">
              receipt_long
            </span>
            <h3 className="section-title">No held bills</h3>
            <p className="card-lead">Hold a bill (F4) when a customer steps away and comes back.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Label</th>
                  <th scope="col">Held at</th>
                  <th scope="col">Cashier</th>
                  <th scope="col">Items</th>
                  <th scope="col">Total</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((held) => (
                  <tr key={held.id}>
                    <td>{held.label || <span className="muted">No label</span>}</td>
                    <td>{held.heldAt}</td>
                    <td>{held.cashierName}</td>
                    <td>{held.itemCount}</td>
                    <td>{formatCents(held.totalCents)}</td>
                    <td className="row-actions">
                      <button
                        type="button"
                        className="btn-inline"
                        disabled={busyId !== null}
                        aria-label={`Resume ${held.label || `held bill ${held.id}`}`}
                        onClick={() => void resume(held.id)}
                      >
                        Resume
                      </button>
                      <button
                        type="button"
                        className="btn-inline"
                        disabled={busyId !== null}
                        aria-label={`Delete ${held.label || `held bill ${held.id}`}`}
                        onClick={() => void remove(held.id)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

interface PaymentDialogProps {
  readonly totalCents: number;
  readonly onClose: () => void;
  readonly onSubmit: (payments: readonly PaymentInput[]) => Promise<string | null>;
}

function PaymentDialog({ totalCents, onClose, onSubmit }: PaymentDialogProps): React.JSX.Element {
  const [method, setMethod] = useState<'cash' | 'card' | 'split'>('cash');
  const [cashReceived, setCashReceived] = useState('');
  const [splitCash, setSplitCash] = useState('');
  const [splitReceived, setSplitReceived] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const totalRupeeText = centsToRupeeText(totalCents);
  const parsedCash = parseRupeesToCents(cashReceived);
  const cashTendered = parsedCash ?? 0;
  const cashChange = method === 'cash' ? cashTendered - totalCents : 0;

  const parsedSplitCash = parseRupeesToCents(splitCash);
  const parsedSplitReceived = parseRupeesToCents(splitReceived);
  const splitCardCents =
    parsedSplitCash !== null && parsedSplitCash > 0 && parsedSplitCash < totalCents
      ? totalCents - parsedSplitCash
      : null;
  const splitChange =
    parsedSplitCash !== null && parsedSplitReceived !== null
      ? parsedSplitReceived - parsedSplitCash
      : 0;

  // F1 to F5 add a denomination to the cash received for the cash part of the payment.
  useEffect(() => {
    function addQuickCash(cents: number): void {
      if (method === 'cash') {
        setCashReceived((current) => centsToRupeeText((parseRupeesToCents(current) ?? 0) + cents));
      } else if (method === 'split') {
        setSplitReceived((current) => centsToRupeeText((parseRupeesToCents(current) ?? 0) + cents));
      }
    }

    function handleQuickKey(event: KeyboardEvent): void {
      const match = QUICK_CASH.find((item) => item.key === event.key);
      if (match === undefined || submittingRef.current || method === 'card') {
        return;
      }
      event.preventDefault();
      addQuickCash(match.cents);
    }

    window.addEventListener('keydown', handleQuickKey);
    return () => window.removeEventListener('keydown', handleQuickKey);
  }, [method]);

  function buildPayments(): { readonly payments: PaymentInput[] } | { readonly error: string } {
    if (method === 'cash') {
      if (parsedCash === null) {
        return { error: 'Enter the cash received.' };
      }
      if (parsedCash < totalCents) {
        return { error: 'Cash received must cover the total.' };
      }
      return { payments: [{ method: 'cash', amountCents: totalCents, tenderedCents: parsedCash }] };
    }
    if (method === 'card') {
      return { payments: [{ method: 'card', amountCents: totalCents }] };
    }
    if (parsedSplitCash === null || parsedSplitCash <= 0 || parsedSplitCash >= totalCents) {
      return { error: 'Enter a cash part more than Rs. 0.00 and less than the total.' };
    }
    if (splitCardCents === null) {
      return { error: 'Enter a valid split.' };
    }
    if (parsedSplitReceived === null) {
      return { error: 'Enter the cash received.' };
    }
    if (parsedSplitReceived < parsedSplitCash) {
      return { error: 'Cash received must cover the cash part.' };
    }
    return {
      payments: [
        { method: 'cash', amountCents: parsedSplitCash, tenderedCents: parsedSplitReceived },
        { method: 'card', amountCents: splitCardCents },
      ],
    };
  }

  async function complete(): Promise<void> {
    if (submittingRef.current) {
      return;
    }
    setError(null);
    const built = buildPayments();
    if ('error' in built) {
      setError(built.error);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const message = await onSubmit(built.payments);
      if (message !== null) {
        setError(message);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const quickCashAllowed = method !== 'card';

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="payment-dialog-title">
        <div className="modal-header">
          <h2 className="section-title" id="payment-dialog-title">
            Payment
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={submitting}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        <div className="amount-due">
          <span>Amount due</span>
          <strong>{formatCents(totalCents)}</strong>
        </div>
        {error !== null && <BillingError message={error} />}

        <fieldset className="radio-fieldset payment-methods">
          <legend>Payment method</legend>
          <div className="payment-method-row">
            <label className="checkbox-row" htmlFor="payment-method-cash">
              <input
                id="payment-method-cash"
                type="radio"
                name="payment-method"
                checked={method === 'cash'}
                disabled={submitting}
                onChange={() => setMethod('cash')}
              />
              <span>Cash</span>
            </label>
            <label className="checkbox-row" htmlFor="payment-method-card">
              <input
                id="payment-method-card"
                type="radio"
                name="payment-method"
                checked={method === 'card'}
                disabled={submitting}
                onChange={() => setMethod('card')}
              />
              <span>Card</span>
            </label>
            <label className="checkbox-row" htmlFor="payment-method-split">
              <input
                id="payment-method-split"
                type="radio"
                name="payment-method"
                checked={method === 'split'}
                disabled={submitting}
                onChange={() => setMethod('split')}
              />
              <span>Split</span>
            </label>
          </div>
        </fieldset>

        {method === 'cash' && (
          <div className="form-stack">
            <div className="field">
              <label htmlFor="payment-cash-received">Cash received (Rs.)</label>
              <input
                id="payment-cash-received"
                className="input"
                inputMode="decimal"
                autoFocus
                value={cashReceived}
                disabled={submitting}
                onChange={(event) => setCashReceived(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void complete();
                  }
                }}
              />
            </div>
          </div>
        )}

        {method === 'card' && (
          <p className="card-lead">
            Take {formatCents(totalCents)} on the card machine, then complete the sale.
          </p>
        )}

        {method === 'split' && (
          <div className="form-stack">
            <div className="form-grid-two">
              <div className="field">
                <label htmlFor="payment-split-cash">Cash part (Rs.)</label>
                <input
                  id="payment-split-cash"
                  className="input"
                  inputMode="decimal"
                  autoFocus
                  value={splitCash}
                  disabled={submitting}
                  onChange={(event) => setSplitCash(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="payment-split-received">Cash received (Rs.)</label>
                <input
                  id="payment-split-received"
                  className="input"
                  inputMode="decimal"
                  value={splitReceived}
                  disabled={submitting}
                  onChange={(event) => setSplitReceived(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void complete();
                    }
                  }}
                />
              </div>
            </div>
            <div className="summary-rows">
              <div className="summary-row">
                <span>Card part</span>
                <span>{splitCardCents !== null ? formatCents(splitCardCents) : '—'}</span>
              </div>
            </div>
          </div>
        )}

        {method !== 'card' && (
          <>
            <div className="quick-tender" role="group" aria-label="Quick cash amounts">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={submitting}
                onClick={() =>
                  method === 'cash'
                    ? setCashReceived(totalRupeeText)
                    : setSplitReceived(totalRupeeText)
                }
              >
                Exact
              </button>
              {QUICK_CASH.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="btn btn-secondary quick-key"
                  disabled={submitting || !quickCashAllowed}
                  aria-keyshortcuts={item.key}
                  onClick={() =>
                    method === 'cash'
                      ? setCashReceived((current) =>
                          centsToRupeeText((parseRupeesToCents(current) ?? 0) + item.cents),
                        )
                      : setSplitReceived((current) =>
                          centsToRupeeText((parseRupeesToCents(current) ?? 0) + item.cents),
                        )
                  }
                >
                  <span className="quick-key-name">{item.key}</span> +{item.label}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-secondary"
                disabled={submitting}
                onClick={() => (method === 'split' ? setSplitReceived('') : setCashReceived(''))}
              >
                Clear
              </button>
            </div>
            <div className="summary-rows">
              <div className="summary-row summary-total">
                <span>Change</span>
                <span
                  className={
                    (method === 'cash' ? cashChange : splitChange) < 0 ? 'stock-negative' : undefined
                  }
                >
                  {(method === 'cash' ? cashChange : splitChange) >= 0
                    ? formatCents(method === 'cash' ? cashChange : splitChange)
                    : 'Not enough cash'}
                </span>
              </div>
            </div>
          </>
        )}

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting}
            onClick={() => void complete()}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              check_circle
            </span>
            {submitting ? 'Completing sale…' : 'Complete sale'}
          </button>
        </div>
      </div>
    </div>
  );
}

type ReceiptPrintState =
  | { readonly kind: 'printing' }
  | { readonly kind: 'printed' }
  | { readonly kind: 'failed'; readonly message: string };

function SaleCompleteDialog({
  sale,
  onNewSale,
}: {
  readonly sale: SaleResult;
  readonly onNewSale: () => void;
}): React.JSX.Element {
  const [printState, setPrintState] = useState<ReceiptPrintState>({ kind: 'printing' });
  const startedRef = useRef(false);
  const printingRef = useRef(false);

  const printReceipt = useCallback(
    async (copy: boolean): Promise<void> => {
      if (printingRef.current) {
        return;
      }
      printingRef.current = true;
      setPrintState({ kind: 'printing' });
      try {
        const result = await window.pos.printingPrintSaleReceipt({ saleId: sale.saleId, copy });
        setPrintState(
          result.ok ? { kind: 'printed' } : { kind: 'failed', message: result.error.message },
        );
      } catch {
        setPrintState({
          kind: 'failed',
          message: 'The secure connection to the app is unavailable. Please try again.',
        });
      } finally {
        printingRef.current = false;
      }
    },
    [sale.saleId],
  );

  // The sale is already saved, so the receipt prints straight away.
  useEffect(() => {
    if (startedRef.current) {
      return;
    }
    startedRef.current = true;
    void printReceipt(false);
  }, [printReceipt]);

  useEffect(() => {
    if (printState.kind !== 'failed') {
      return;
    }
    function handleKey(event: KeyboardEvent): void {
      if (event.key === 'Enter') {
        event.preventDefault();
        void printReceipt(false);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onNewSale();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [printState.kind, printReceipt, onNewSale]);

  const failed = printState.kind === 'failed';

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-narrow"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sale-complete-title"
      >
        <div className="sale-complete-header">
          <span className="material-symbols-outlined sale-complete-icon" aria-hidden="true">
            check_circle
          </span>
          <h2 className="section-title" id="sale-complete-title">
            Sale complete
          </h2>
        </div>
        <div className="summary-rows">
          <div className="summary-row">
            <span>Bill number</span>
            <strong>{sale.billNumber}</strong>
          </div>
          <div className="summary-row">
            <span>Receipt check code</span>
            <strong>{`${sale.billNumber.replace('B-', '')}-${sale.checkCode}`}</strong>
          </div>
          <div className="summary-row">
            <span>Total</span>
            <span>{formatCents(sale.totalCents)}</span>
          </div>
          {sale.payments.map((payment) => (
            <div className="summary-row" key={payment.method}>
              <span>{payment.method === 'cash' ? 'Cash' : 'Card'}</span>
              <span>{formatCents(payment.amountCents)}</span>
            </div>
          ))}
          <div className="summary-row summary-total">
            <span>Change</span>
            <span>{formatCents(sale.changeCents)}</span>
          </div>
        </div>
        {sale.vatEnabled && (
          <p className="hint">
            VAT {bpsToPercent(sale.vatRateBps)}%: {formatCents(sale.vatCents)} · Value excluding VAT{' '}
            {formatCents(sale.valueExcludingVatCents)}
          </p>
        )}

        {printState.kind === 'printing' && (
          <p className="hint" role="status">
            Printing receipt…
          </p>
        )}
        {printState.kind === 'printed' && <BillingSuccess message="Receipt printed." />}
        {printState.kind === 'failed' && (
          <div className="alert alert-warning" role="alert">
            <span className="material-symbols-outlined" aria-hidden="true">
              warning
            </span>
            <div>
              <strong>Sale saved, but the receipt did not print.</strong>
              <div>{printState.message}</div>
              <div>Check the printer power, paper and cable, then retry.</div>
            </div>
          </div>
        )}

        <div className="form-actions">
          {failed ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={onNewSale}>
                Continue without receipt (Esc)
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void printReceipt(false)}>
                Retry print (Enter)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={printState.kind === 'printing'}
                onClick={() => void printReceipt(true)}
              >
                Print again
              </button>
              <button type="button" className="btn btn-primary" autoFocus onClick={onNewSale}>
                New sale
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}