// The H1 "Twin Rolling Hills" mark (spec 0034), on a 64 by 64 grid. Every curve is a cubic Bezier (C) whose
// tangents meet level or in line at the joins, so no hill has a peak; the rest are straight edges below the badge.
export const HILL_VIEWBOX = '0 0 64 64'
export const HILL_BADGE = { x: 2, y: 2, size: 60, r: 15 }
export const HILL_BACK = 'M-2 44 C6 30 16 20 26 20 C36 20 44 34 66 34 V66 H-2 Z'
export const HILL_FRONT = 'M-2 54 C14 54 26 36 42 36 C54 36 60 44 66 46 V66 H-2 Z'
