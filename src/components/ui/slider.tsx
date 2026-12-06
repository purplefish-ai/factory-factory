import * as React from 'react';
import { cn } from '@/lib/utils';

interface SliderProps extends Omit<
  React.ComponentProps<'input'>,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'min' | 'max' | 'step' | 'ref'
> {
  /** Controlled value; leave unset to let the slider keep its own. */
  value?: number;
  /** Starts at `min` when omitted, as the Radix slider did, not halfway. */
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
  /** Each value while dragging, and each keyboard step. */
  onValueChange?: (value: number) => void;
  /** The value the user settles on: at release after a drag, and after each keyboard step. */
  onValueCommit?: (value: number) => void;
}

/**
 * A single-thumb slider on a native range input, so arrow keys, Page Up/Down
 * and Home/End step it and `role="slider"` comes from the element. The track,
 * filled to the value, and the thumb are drawn in globals.css.
 */
function Slider({
  className,
  style,
  value,
  defaultValue,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  onValueCommit,
  ...props
}: SliderProps) {
  const [ownValue, setOwnValue] = React.useState(defaultValue ?? min);
  const current = value ?? ownValue;
  const fill = max > min ? ((Math.min(max, Math.max(min, current)) - min) / (max - min)) * 100 : 0;
  const sliderStyle: React.CSSProperties & { '--slider-fill': string } = {
    ...style,
    '--slider-fill': `${fill}%`,
  };

  // React's onChange follows `input`; the native `change` event is the commit.
  // It reports the value the user moved to, even if a controlled owner has not
  // shown it (React has already put the owner's value back on the input).
  const inputRef = React.useRef<HTMLInputElement>(null);
  const movedTo = React.useRef<number | null>(null);
  const commit = React.useEffectEvent((input: HTMLInputElement) => {
    const next = movedTo.current ?? input.valueAsNumber;
    movedTo.current = null;
    onValueCommit?.(next);
  });
  React.useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    const onCommit = () => commit(input);
    input.addEventListener('change', onCommit);
    return () => input.removeEventListener('change', onCommit);
  }, []);

  return (
    <input
      ref={inputRef}
      type="range"
      data-slot="slider"
      min={min}
      max={max}
      step={step}
      value={current}
      onChange={(event) => {
        const next = event.currentTarget.valueAsNumber;
        movedTo.current = next;
        if (value === undefined) {
          setOwnValue(next);
        }
        onValueChange?.(next);
      }}
      style={sliderStyle}
      className={cn('block w-full', className)}
      {...props}
    />
  );
}

export { Slider };
