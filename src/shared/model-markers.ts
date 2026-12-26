// Protocol delimiters and channel diagnostics, not ordinary English dialogue.
// Existing prose can quote these literally. Only the writer rejects new ones.
// The local reader points them out without removing or interpreting anything.
const protocol = /<\|(?:im_(?:start|end|sep)|endoftext|(?:start|end)_header_id|eo[tm]_id|(?:begin|end)_of_text|channel|message|return|constrain|call)\|>|\[im_(?:start|end|sep)\]|<\s*\/?\s*(?:analysis|think|thinking|reasoning|tool_(?:call|response))\s*>|\b(?:analysis|final|commentary)\s+channel\s+invalid\b|\b(?:invalid|unknown)\s+(?:analysis|final|commentary)\s+channel\b/iu;

export const markerWarning = '可能混入了模型控制标记，请核对附近的文字';

export function firstModelMarker(text: string) {
  return protocol.exec(text);
}

export function* modelMarkers(text: string) {
  for (const match of text.matchAll(new RegExp(protocol.source, 'giu'))) yield match[0];
}
