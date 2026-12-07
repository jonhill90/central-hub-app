'use client'
// Spec 0062 (XR-M03): a real count shown counting up to itself (useCountUp.ts). It renders the number alone, no wrapper,
// so the server and a page with no script show the final number in place, and motion reduced shows it at once.
import { useCountUp } from './useCountUp'

export function CountUp({ value, ms }: { value: number; ms?: number }) {
  const n = useCountUp(value, { ms })
  return <>{n.toLocaleString('en-US')}</>
}
