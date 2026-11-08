import { useRef, useState, useEffect } from 'preact/hooks';
import { Popover } from 'antd';

interface Props {
  value: string;
  // The single-line truncation style (whiteSpace/overflow/textOverflow,
  // plus font/color) the caller already applies — reused verbatim here so
  // the value looks identical whether or not it ends up wrapped in a
  // Popover. Passed in rather than hardcoded since ApiCallModal's
  // KeyValueGrid and SmsBodyModal's ParsedFieldsGrid use slightly
  // different font sizes for their values.
  style: preact.JSX.CSSProperties;
  dir?: 'auto' | 'ltr' | 'rtl';
}

// HDD-TODO #24 — KVP grid values (ApiCallModal's KeyValueGrid and
// SmsBodyModal's ParsedFieldsGrid) truncate long values with an ellipsis
// and only offer a hover `title` tooltip to see the full text — unreachable
// on a touchscreen. Measures its own overflow after render (scrollWidth vs.
// clientWidth) and, only when the value is actually cut off, makes it
// tap-to-reveal via a click-triggered Popover. Values that already fit
// render exactly as a plain div, same as before — no extra chrome added
// just because a value happens to be on a narrow viewport.
export function TruncatedValue({ value, style, dir }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [truncated, setTruncated] = useState(false);

  // #270: useEffect, not useLayoutEffect. Under preact/compat antd injects its styles in layout
  // effects too; measuring in one first forced a style pass without them, so every antd Tag
  // mounted in the same render then animated (font-size, colour) into its real style.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setTruncated(el.scrollWidth > el.clientWidth);
  }, [value]);

  const valueNode = (
    <div
      ref={ref}
      dir={dir}
      title={truncated ? undefined : value}
      style={truncated ? { ...style, cursor: 'pointer' } : style}
    >
      {value}
    </div>
  );

  if (!truncated) return valueNode;

  return (
    <Popover
      trigger="click"
      content={
        <div
          dir={dir}
          style={{
            maxWidth: '70vw',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            color: style.color,
          }}
        >
          {value}
        </div>
      }
    >
      {valueNode}
    </Popover>
  );
}
