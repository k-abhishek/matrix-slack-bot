import type { KnownBlock } from '@slack/types';
import type { AnalysisOutcome } from '../../../modules/analysis/analysis.types';

const MAX_BLOCKS = 50;
const MAX_SECTION_CHARS = 2900;

function truncateText(text: string, maxLen = MAX_SECTION_CHARS): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 3)}...`;
}

function formatRefs(timestamps: string[], permalinksByTs: Record<string, string>): string {
  if (!timestamps.length) return '_no message ref_';
  return timestamps
    .slice(0, 3)
    .map((ts) => {
      const url = permalinksByTs[ts];
      return url ? `<${url}|msg>` : `\`${ts}\``;
    })
    .join(', ');
}

function addSection(blocks: KnownBlock[], text: string): void {
  if (blocks.length >= MAX_BLOCKS - 1) return;
  blocks.push({
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: truncateText(text),
    },
  });
}

export interface FormattedAnalysisPayload {
  text: string;
  blocks: KnownBlock[];
}

export function formatAnalysisBlocks(outcome: AnalysisOutcome): FormattedAnalysisPayload {
  const { analysis, permalinksByTs, operation, messageCount, truncated, empty } = outcome;
  const titleMap: Record<string, string> = {
    summarize: 'Conversation Summary',
    gaps: 'Gap & Unanswered Question Analysis',
    decisions: 'Extracted Decisions',
    actions: 'Extracted Action Items',
  };

  const title = titleMap[operation] || 'Conversation Analysis';
  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: title, emoji: true },
    },
  ];

  if (empty) {
    addSection(blocks, analysis.summary || 'No accessible messages found.');
    return { text: `${title}: No accessible messages found.`, blocks };
  }

  addSection(
    blocks,
    `*Summary* (${messageCount} messages${truncated ? ', truncated to latest window' : ''}):\n${analysis.summary || 'No summary generated.'}`
  );

  if (analysis.keyPoints.length > 0) {
    const pts = analysis.keyPoints.map((p) => `• ${p}`).join('\n');
    addSection(blocks, `*Key Points:*\n${pts}`);
  }

  if (analysis.gaps.length > 0) {
    const lines = analysis.gaps.map(
      (g) =>
        `• *[${g.severity}]* ${g.question} — _${g.reason}_ (${g.evidenceType}; ${formatRefs(g.sourceMessageTs, permalinksByTs)})`
    );
    addSection(blocks, `*Unresolved Questions & Gaps:*\n${lines.join('\n')}`);
  } else if (operation === 'gaps') {
    addSection(blocks, '*Unresolved Questions & Gaps:*\nNone identified from available evidence.');
  }

  if (analysis.decisions.length > 0) {
    const lines = analysis.decisions.map(
      (d) =>
        `• ${d.description} (${d.evidenceType}; ${formatRefs(d.sourceMessageTs, permalinksByTs)})`
    );
    addSection(blocks, `*Decisions:*\n${lines.join('\n')}`);
  } else if (operation === 'decisions') {
    addSection(blocks, '*Decisions:*\nNo explicit decisions identified.');
  }

  if (analysis.actionItems.length > 0) {
    const lines = analysis.actionItems.map(
      (a) =>
        `• ${a.description} — Owner: \`${a.owner || 'unclear'}\`, Due: \`${a.dueDate || 'unclear'}\`, Status: \`${a.status}\` (${a.evidenceType}; ${formatRefs(a.sourceMessageTs, permalinksByTs)})`
    );
    addSection(blocks, `*Action Items:*\n${lines.join('\n')}`);
  } else if (operation === 'actions') {
    addSection(blocks, '*Action Items:*\nNo action items identified.');
  }

  if (blocks.length < MAX_BLOCKS) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: 'Delivered privately. Owners/dates marked `unclear` when not explicitly supported by message evidence.',
        },
      ],
    });
  }

  return {
    text: `${title}: ${analysis.summary || `${messageCount} messages analyzed.`}`,
    blocks: blocks.slice(0, MAX_BLOCKS),
  };
}
