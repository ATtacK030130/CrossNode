import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';

/** Presentation only. The server's raw reply and execution evidence are retained. */
export function goalReplyText(text: string, reportTag: string, streaming: boolean): string {
  if (!/^crossnode-goal-[a-f0-9]{32}$/.test(reportTag)) return text;
  const open = '<' + reportTag + '>', close = '</' + reportTag + '>';
  const start = text.lastIndexOf(open);
  if (start >= 0 && text.indexOf(open) === start) {
    const suffix = text.slice(start).trimEnd();
    if (suffix.endsWith(close)) {
      const before = text.slice(0, start).trimEnd();
      try {
        const report = JSON.parse(suffix.slice(open.length, -close.length));
        if (typeof report.summary !== 'string' || typeof report.progress !== 'boolean'
          || !['continue', 'complete', 'blocked'].includes(report.status)
          || Object.keys(report).some(key => !['summary', 'progress', 'status'].includes(key))) return text;
        return before || report.summary.trim();
      } catch { return text; }
    }
    if (streaming && !suffix.includes(close)) return text.slice(0, start).trimEnd();
  }
  if (streaming) {
    const partial = text.lastIndexOf('<');
    if (partial >= 0 && open.startsWith(text.slice(partial))) return text.slice(0, partial).trimEnd();
  }
  return text;
}

export function goalReplyOutput(output: AssistantOutput | undefined, reportTag: string, streaming: boolean): AssistantOutput | undefined {
  if (!output) return output;
  let changed = false;
  const messages = output.messages.map(message => {
    const text = goalReplyText(message.text, reportTag, streaming && message.status === 'streaming');
    if (text === message.text) return message;
    changed = true;
    return { ...message, text };
  });
  return changed ? { ...output, messages } : output;
}
