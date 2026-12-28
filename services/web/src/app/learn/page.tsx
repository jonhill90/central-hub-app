import { BrainTrainingStudio } from '@/components/BrainTrainingStudio'
import './learn.css'

export default async function LearnPage({ searchParams }: { searchParams: Promise<{ topic?: string | string[] }> }) {
  const { topic } = await searchParams
  return <BrainTrainingStudio key={String(topic)} topic={Array.isArray(topic) ? topic[0] : topic} />
}
