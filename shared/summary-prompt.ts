// The summary an assistant writes first when a page link is shared with it.
// The person can replace this prompt from the Summary tab; an empty prompt restores it.
export const defaultSummaryPrompt =
  'Read this paper or article and give a summary of its key points, anecdotes, and proof points. '+
  'Only if necessary, mention key concepts one should know as background.';

export const summaryPrompt = (custom?:string|null) => custom?.trim() || defaultSummaryPrompt;
