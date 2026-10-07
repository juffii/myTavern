import Handlebars from 'handlebars';
import DOMPurify from 'dompurify';
import { applyLocale } from '../i18n';

const templates = new Map<string, Handlebars.TemplateDelegate>();
function render(path: string, source: string, data: Record<string, any>, sanitize: boolean, localize: boolean): string {
  const compile = templates.get(path) ?? Handlebars.compile(source); templates.set(path, compile);
  const output = compile(data); const safe = sanitize ? DOMPurify.sanitize(output) : output;
  if (!localize) return safe; const element = document.createElement('div'); element.innerHTML = safe; applyLocale(element); return element.innerHTML;
}
function extensionPath(name: string, template: string): string {
  const parts = [name, template].flatMap(part => part.split('/')); if (parts.some(part => !part || part === '..' || part === '.')) throw new Error('Invalid template path');
  return `/scripts/extensions/${name.split('/').map(encodeURIComponent).join('/')}/${template.split('/').map(encodeURIComponent).join('/')}.html`;
}
export async function renderExtensionTemplateAsync(name: string, template: string, data: Record<string, any> = {}, sanitize = true, localize = true): Promise<string> {
  const path = extensionPath(name, template); if (templates.has(path)) return render(path, '', data, sanitize, localize);
  const response = await fetch(path); if (!response.ok) throw new Error(`Error loading ${path}: ${response.status}`); return render(path, await response.text(), data, sanitize, localize);
}
export function renderExtensionTemplate(name: string, template: string, data: Record<string, any> = {}, sanitize = true, localize = true): string {
  const path = extensionPath(name, template); if (templates.has(path)) return render(path, '', data, sanitize, localize);
  const request = new XMLHttpRequest(); request.open('GET', path, false); request.send(); if (request.status < 200 || request.status >= 300) throw new Error(`Error loading ${path}: ${request.status}`);
  return render(path, request.responseText, data, sanitize, localize);
}
