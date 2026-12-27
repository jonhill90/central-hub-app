'use client'
import { useEffect } from 'react'

/**
 * Dev-only react-grab loader (zero production bundle footprint).
 * Rendered exclusively when process.env.NODE_ENV === 'development'.
 */
export function DevReactGrab() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return
    void import('react-grab')
  }, [])
  return null
}
