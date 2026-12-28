import { respondProfile } from '@/lib/operator-profile-control'

export const dynamic = 'force-dynamic'

// SPEC-0128: the signed-in admin's operator rules. GET reads the compiled profile, POST saves a rule or tests a reply,
// DELETE ?id= deactivates a rule.
export { respondProfile as GET, respondProfile as POST, respondProfile as DELETE }
