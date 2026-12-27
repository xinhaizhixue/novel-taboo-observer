// Protocol delimiters and channel diagnostics, not ordinary English dialogue.
// Existing prose can quote these literally. Only the writer rejects new ones.
// The local reader points them out without removing or interpreting anything.
const protocol = /<\|(?:im_(?:start|end|sep)|endoftext|(?:start|end)_header_id|eo[tm]_id|(?:begin|end)_of_text|channel|message|return|constrain|call)\|>|\[im_(?:start|end|sep)\]|<\s*\/?\s*(?:analysis|think|thinking|reasoning|tool_(?:call|response))\s*>|\b(?:analysis|final|commentary)\s+channel\s+invalid\b|\b(?:invalid|unknown)\s+(?:analysis|final|commentary)\s+channel\b/iu;

export const markerWarning = '可能混入了模型控制标记，请核对附近的文字';

// Some responses switch from prose to a channel self-description without a
// delimiter. Require an independent output cue nearby, on the same line.
// Return only the diagnostic so an edit to adjacent prose stays possible.
const identity = /\bi(?:['’]m|[ \t]+am)[ \t]+(?:(?:a|the)[ \t]+)?(?:(?:ai|language)[ \t]+)?model[ \t]+in[ \t]+(?:the[ \t]+)?(?:analysis|commentary|final)(?:[ \t]+channel)?\b/iu;
const outputCue = /\b(?:final[ \t]+(?:only|answer|response|output)|(?:word|character|token)[ \t]+count|(?:return|output|respond[ \t]+with)[ \t]+only)\b/iu;
function* diagnostics(text: string) {
  if (!identity.test(text)) return;
  for (const match of text.matchAll(new RegExp(identity.source, 'giu'))) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - 240), match.index).split(/[\r\n]/u).at(-1)!;
    const after = text.slice(end, end + 240).split(/[\r\n]/u)[0];
    if (outputCue.test(before) || outputCue.test(after)) yield match;
  }
}

export function firstModelMarker(text: string) {
  const mark = protocol.exec(text);
  for (const cue of diagnostics(text)) return !mark || cue.index < mark.index ? cue : mark;
  return mark;
}

export function* modelMarkers(text: string) {
  for (const match of text.matchAll(new RegExp(protocol.source, 'giu'))) yield match[0];
  for (const match of diagnostics(text)) yield match[0];
}
