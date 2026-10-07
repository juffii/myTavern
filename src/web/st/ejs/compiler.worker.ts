import ejs from 'ejs/ejs.min.js';

// Only compilation runs here. Templates still receive the live execution context on the page.
self.onmessage = (event: MessageEvent<{ id: number; content: string; options: Record<string, unknown> }>) => {
  const { id, content, options } = event.data;
  try { self.postMessage({ id, source: ejs.compile(content, { ...options, client: true }).toString() }); }
  catch (error) { self.postMessage({ id, error: { name: (error as Error).name, message: (error as Error).message } }); }
};
