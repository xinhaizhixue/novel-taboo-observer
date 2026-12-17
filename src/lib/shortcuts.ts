type Chord = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

// Do not consume system shortcuts such as macOS Control-Command-F.
export function primaryShortcut(event: Chord, shift = false) {
  return !event.altKey && event.ctrlKey !== event.metaKey && event.shiftKey === shift;
}
export function plainShortcut(event: Chord, shift = false) {
  return !event.altKey && !event.metaKey && !event.ctrlKey && event.shiftKey === shift;
}
export function nextMatch(event: Chord & Pick<KeyboardEvent, 'key'>) {
  return (
    (plainShortcut(event, event.shiftKey) && event.key === 'F3') ||
    (primaryShortcut(event, event.shiftKey) && event.key.toLowerCase() === 'g')
  );
}
