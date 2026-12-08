import { z } from 'zod';

export type AnalysisType = 'summarize' | 'gaps' | 'decisions' | 'actions';

export const evidenceTypeSchema = z.enum(['explicit', 'inferred']).default('explicit');

export const decisionSchema = z.object({
  description: z.string().min(1),
  participants: z.array(z.string()).default([]),
  evidenceType: evidenceTypeSchema,
  sourceMessageTs: z.array(z.string()).default([]),
});

export const gapSchema = z.object({
  question: z.string().min(1),
  reason: z.string().min(1),
  severity: z.enum(['low', 'medium', 'high']).default('medium'),
  evidenceType: evidenceTypeSchema,
  sourceMessageTs: z.array(z.string()).default([]),
});

export const actionItemSchema = z.object({
  description: z.string().min(1),
  owner: z.string().default('unclear'),
  dueDate: z.string().default('unclear'),
  status: z.enum(['pending', 'completed', 'unclear']).default('unclear'),
  evidenceType: evidenceTypeSchema,
  sourceMessageTs: z.array(z.string()).default([]),
});

export const conversationAnalysisSchema = z.object({
  summary: z.string().default(''),
  keyPoints: z.array(z.string()).default([]),
  decisions: z.array(decisionSchema).default([]),
  gaps: z.array(gapSchema).default([]),
  actionItems: z.array(actionItemSchema).default([]),
});

export type ConversationAnalysis = z.infer<typeof conversationAnalysisSchema>;

export interface AnalysisOutcome {
  operation: AnalysisType;
  channelId: string;
  threadTs?: string;
  messageCount: number;
  truncated: boolean;
  empty: boolean;
  analysis: ConversationAnalysis;
  permalinksByTs: Record<string, string>;
}
