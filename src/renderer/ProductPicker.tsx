import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ProductSummary } from '../shared/inventory';
import { formatQuantity } from '../shared/money';

const RESULT_LIMIT = 12;
const SEARCH_DELAY_MS = 150;

interface ProductPickerProps {
  readonly id: string;
  readonly label: string;
  readonly selected: ProductSummary | null;
  readonly includeInactive?: boolean;
  readonly disabled?: boolean;
  readonly onSelect: (product: ProductSummary | null) => void;
}

/**
 * Finds a product by name, receipt name, category or barcode (part of a barcode is enough).
 * A scanner sends the full barcode followed by Enter, which picks that product straight away.
 */
export function ProductPicker({
  id,
  label,
  selected,
  includeInactive = false,
  disabled = false,
  onSelect,
}: ProductPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ProductSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const requestRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const text = query.trim();
    if (text === '' || selected !== null) {
      setResults([]);
      setTotal(0);
      return;
    }
    const request = requestRef.current + 1;
    requestRef.current = request;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void runSearch(text, request);
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
    // The search reruns only when the typed text or the selection changes.
  }, [query, selected, includeInactive]);

  /** Returns every match found (not only the shown ones), or null when the search failed or was replaced. */
  async function runSearch(text: string, request: number): Promise<ProductSummary[] | null> {
    try {
      const response = await window.pos.inventoryListProducts({ search: text, includeInactive });
      if (request !== requestRef.current) {
        return null;
      }
      if (!response.ok) {
        setMessage(response.error.message);
        return null;
      }
      setResults(response.data.items.slice(0, RESULT_LIMIT));
      setTotal(response.data.total);
      setHighlight(0);
      setMessage(null);
      return response.data.items;
    } catch {
      setMessage('The secure connection to the app is unavailable. Please try again.');
      return null;
    } finally {
      if (request === requestRef.current) {
        setSearching(false);
      }
    }
  }

  function choose(product: ProductSummary): void {
    setQuery('');
    setResults([]);
    setMessage(null);
    onSelect(product);
  }

  async function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): Promise<void> {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight((current) => Math.min(current + 1, Math.max(results.length - 1, 0)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((current) => Math.max(current - 1, 0));
      return;
    }
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    const text = query.trim();
    if (text === '') {
      return;
    }
    // A scanner's Enter comes straight after the code, so search now rather than wait for the timer.
    const request = requestRef.current + 1;
    requestRef.current = request;
    const matches = await runSearch(text, request);
    if (matches === null) {
      return;
    }
    const exact = matches.find((item) => item.barcode === text);
    if (exact !== undefined) {
      choose(exact);
    } else if (matches.length === 1 && matches[0] !== undefined) {
      choose(matches[0]);
    }
  }

  if (selected !== null) {
    return (
      <div className="product-picker">
        <span className="product-picker-label">{label}</span>
        <div className="product-picked">
          <div>
            <strong>{selected.name}</strong>
            <div className="hint">
              {selected.barcode !== null && selected.barcode !== '' ? `Barcode ${selected.barcode} · ` : 'No barcode · '}
              Stock on hand {formatQuantity(selected.stockThousandths)} {selected.unit}
            </div>
          </div>
          <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => onSelect(null)}>
            Change
          </button>
        </div>
      </div>
    );
  }

  const listId = `${id}-results`;
  const open = query.trim() !== '' && (results.length > 0 || searching || message !== null);
  return (
    <div className="product-picker">
      <label htmlFor={id}>{label}</label>
      <input
        ref={inputRef}
        id={id}
        className="input"
        type="search"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        placeholder="Type a name, part of a barcode, or scan"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={results[highlight] ? `${id}-option-${results[highlight].id}` : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={(event) => void handleKeyDown(event)}
      />
      {open && (
        <div className="product-results" id={listId} role="listbox" aria-label={`${label} matches`}>
          {results.map((product, index) => (
            <button
              key={product.id}
              id={`${id}-option-${product.id}`}
              type="button"
              role="option"
              aria-selected={index === highlight}
              className={index === highlight ? 'product-result product-result-current' : 'product-result'}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => choose(product)}
            >
              <span className="product-result-name">{product.name}</span>
              <span className="product-result-meta">
                {product.barcode !== null && product.barcode !== '' ? product.barcode : 'No barcode'} ·{' '}
                {formatQuantity(product.stockThousandths)} {product.unit} in stock
              </span>
            </button>
          ))}
          {results.length === 0 && !searching && message === null && (
            <div className="product-result-empty">No product matches. Check the spelling or the barcode.</div>
          )}
          {message !== null && <div className="product-result-empty">{message}</div>}
          {total > results.length && (
            <div className="product-result-empty">
              Showing {results.length} of {total}. Keep typing to narrow the list.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
