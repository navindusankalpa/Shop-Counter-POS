import { toSVG } from 'bwip-js/node';

/** Code 128 barcode (set B) as SVG markup, used for the printed tax invoice. */
export function code128Svg(data: string): string {
  if (data.length === 0 || data.length > 40 || !/^[\x20-\x7e]+$/.test(data)) {
    throw new RangeError('Barcode text must be 1 to 40 printable characters.');
  }
  return toSVG({
    bcid: 'code128',
    text: data,
    scale: 2,
    height: 12,
    includetext: false,
  });
}
