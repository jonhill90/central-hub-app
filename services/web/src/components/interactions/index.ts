// Spec 0054: the X-research interaction components, one import for every route. Each is driven by HubActivityEvents
// (src/lib/hub-activity-stream.ts) or live Hub counts, and shows an honest idle state when there are none.
export { AgentCursor, BotHead, IdleNote, LiveBadge, VerbPill } from './parts'
export { ActivityStepper, AgentOrbLayer, ContradictionArc, LinkPulse, NeighbourSpotlight, VerbTagOverlay, verbTone, type OverlayNode } from './GraphOverlays'
export { paintAgentOrbs, paintContradictions, paintGloss, paintLensStreak, paintLinkPulses, paintOrrery, paintPedestal, paintVerbTags, toScreen, type Tones } from './canvas'
export { EvidenceWaffle, ProofTrailPanel } from './Evidence'
export { ChangedOvernightDigest, DefaultIfNoReplyCard, MilestoneTrack, NightShiftGrid } from './HomeInteractions'
export { ESCALATION_LINE, EdgeBundledRunGraph, EscalationBar, HandoffFlow, SearchFanTrace, SwarmPlume, TaskPickupStrip, TerminalAgentTree, VerdictSorter, VerifiedStamp } from './RunInteractions'
export { AgentsAtWorkStrip, FleetList, OneScenePerAgent, SceneArt, StatSheet20 } from './AgentInteractions'
export { HoloAgentCard } from './HoloAgentCard'
export { NotebookReadActivityCard, TaskCoordinationStrip } from './WorkInteractions'
export { HarnessFlowAtlas, litSpokes, type AtlasSpoke } from './HarnessFlowAtlas'
export { AgentDetailDeck, AgentsActivityDeck, HomeActivityDeck, NightShiftDeck, NotebookActivityDeck, RunDetailActivityDeck, RunsActivityDeck, WorkActivityDeck, eventsOfAgent, type DeckProps } from './decks'
