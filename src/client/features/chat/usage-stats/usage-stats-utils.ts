import {
  CONTEXT_CRITICAL_THRESHOLD,
  CONTEXT_WARNING_THRESHOLD,
  type SessionCost,
} from '@/lib/chat-protocol';

export function formatSessionCost({ amount, currency }: SessionCost): string {
  const isCurrencyCode = /^[A-Z]{3}$/.test(currency);
  const options: Intl.NumberFormatOptions = { maximumFractionDigits: 6 };
  if (isCurrencyCode) {
    options.style = 'currency';
    options.currency = currency;
    options.currencyDisplay = 'code';
  }
  const minimumDisplayedAmount = 0.000_001;
  const belowDisplayPrecision = amount > 0 && amount < minimumDisplayedAmount;
  const displayedAmount = belowDisplayPrecision ? minimumDisplayedAmount : amount;
  const formatter = new Intl.NumberFormat(undefined, options);
  const formatted = formatter.format(displayedAmount === 0 ? 0 : displayedAmount);
  const value = isCurrencyCode ? formatted : `${formatted} ${currency}`;
  return belowDisplayPrecision ? `< ${value}` : value;
}

/**
 * Gets the text color class based on usage percentage.
 */
export function getUsageColorClass(
  percentage: number | null,
  warningClass = 'text-warning'
): string {
  if (percentage === null) {
    return 'text-muted-foreground';
  }
  if (percentage >= CONTEXT_CRITICAL_THRESHOLD * 100) {
    return 'text-destructive';
  }
  if (percentage >= CONTEXT_WARNING_THRESHOLD * 100) {
    return warningClass;
  }
  return 'text-muted-foreground';
}
