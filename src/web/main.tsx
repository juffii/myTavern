// first: a play-test's sandboxed app guards its requests before any other module runs
import './st/sandbox-guard';
import { createRoot } from 'react-dom/client';
import './ui/mytavern.css';
import { App } from './ui/App';
import { initShell } from './ui/shell';
import { boot } from './store';

// the ST page chrome first (drawers, send form, chat element), then panels, then data
initShell();
createRoot(document.getElementById('mt-react')!).render(<App />);
void boot();
