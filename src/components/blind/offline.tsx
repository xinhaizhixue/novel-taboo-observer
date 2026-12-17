import { createRoot } from 'react-dom/client';
import type { ReadingBook } from '../../shared/blind-book';
import { ReadingRoom } from './ReadingRoom';

// Standalone local report. Only anonymized display fields and the key for a
// later reveal belong in this file. Do not embed a notebook or any run logs.
const mount = document.getElementById('reading-room');
const data = document.getElementById('reading-data')?.textContent;
if (mount && data) {
  const book = JSON.parse(data) as ReadingBook;
  createRoot(mount).render(<ReadingRoom book={book} />);
}
