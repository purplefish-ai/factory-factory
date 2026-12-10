import {
  CONTEXT_CRITICAL_THRESHOLD,
  CONTEXT_WARNING_THRESHOLD,
  type SessionCost,
  type TokenStats,
} from '@/lib/chat-protocol';

export function formatSessionCost({ amount, currency }: SessionCost): string {
  const formatter = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    maximumFractionDigits: 6,
  });
  const minimumDisplayedAmount = 0.000_001;
  if (amount > 0 && amount < minimumDisplayedAmount) {
    return `< ${formatter.format(minimumDisplayedAmount)}`;
  }
  return formatter.format(amount === 0 ? 0 : amount);
}

/**
 * Calculates context window usage percentage.
 * Returns 0 if context window is not available.
 */
export function calculateContextUsagePercentage(stats: TokenStats): number {
  if (!stats.contextWindow || stats.contextUsedTokens == null) {
    return 0;
  }
  const usedTokens = stats.contextUsedTokens;
  return Math.min((usedTokens / stats.contextWindow) * 100, 100);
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

/**
 * Gets the progress bar color class based on usage percentage.
 */
export function getProgressColorClass(percentage: number): string {
  if (percentage >= CONTEXT_CRITICAL_THRESHOLD * 100) {
    return '[&>div]:bg-destructive';
  }
  if (percentage >= CONTEXT_WARNING_THRESHOLD * 100) {
    return '[&>div]:bg-warning';
  }
  return '[&>div]:bg-success';
}
