// No application controller is loaded. Only an ordinal crosses to a stub receiver.
let attempt = 0;
window.workbench.onPrepareClose(async (choice) => {
  attempt++;
  await window.workbench.updateBufferState(attempt);
  if ([6, 7, 9, 11].includes(attempt)) return 'unsent';
  if (attempt === 8 || attempt === 10) {
    if (choice !== 'keep') throw new Error('Incorrect retention choice');
    return attempt === 8 ? 'unsent-error' : 'ready';
  }
  if (attempt === 12 && choice !== 'discard') return 'changed';
  return attempt === 2 ? 'composing' : attempt === 3 ? 'changed' : 'ready';
});
