// first: a tool's tab keeps its settings to itself before any other module runs
import './st/tab-page';
// then SillyTavern's page libraries and stylesheets, as its index.html loads them before its scripts
import './st/page-libs';
import './styles';
import { createRoot } from 'react-dom/client';
import './ui/mytavern.css';
import { App } from './ui/App';
import { initShell } from './ui/shell';
import { boot } from './store';
import { installOfflineShell } from './first-paint';

installOfflineShell();
// the ST page chrome first (drawers, send form, chat element), then panels, then data
initShell();
createRoot(document.getElementById('mt-react')!).render(<App />);
void boot();
