import Handlebars from 'handlebars';
import DOMPurify from 'dompurify';
import { applyLocale } from '../i18n';

const templates = new Map<string, Handlebars.TemplateDelegate>();
function render(path: string, source: string, data: Record<string, any>, sanitize: boolean, localize: boolean): string {
  const compile = templates.get(path) ?? Handlebars.compile(source); templates.set(path, compile);
  const output = compile(data); const safe = sanitize ? DOMPurify.sanitize(output) : output;
  if (!localize) return safe; const element = document.createElement('div'); element.innerHTML = safe; applyLocale(element); return element.innerHTML;
}
function templatePath(base: string, parts: string[]): string {
  const segments = parts.flatMap(part => part.split('/')); if (segments.some(part => !part || part === '..' || part === '.')) throw new Error('Invalid template path');
  return `${base}/${segments.map(encodeURIComponent).join('/')}.html`;
}
const extensionPath = (name: string, template: string) => templatePath('/scripts/extensions', [name, template]);
async function renderAsync(path: string, data: Record<string, any>, sanitize: boolean, localize: boolean): Promise<string> {
  if (templates.has(path)) return render(path, '', data, sanitize, localize);
  const response = await fetch(path); if (!response.ok) throw new Error(`Error loading ${path}: ${response.status}`); return render(path, await response.text(), data, sanitize, localize);
}
function renderSync(path: string, data: Record<string, any>, sanitize: boolean, localize: boolean): string {
  if (templates.has(path)) return render(path, '', data, sanitize, localize);
  const request = new XMLHttpRequest(); request.open('GET', path, false); request.send(); if (request.status < 200 || request.status >= 300) throw new Error(`Error loading ${path}: ${request.status}`);
  return render(path, request.responseText, data, sanitize, localize);
}
export const renderExtensionTemplateAsync = (name: string, template: string, data: Record<string, any> = {}, sanitize = true, localize = true) => renderAsync(extensionPath(name, template), data, sanitize, localize);
export const renderExtensionTemplate = (name: string, template: string, data: Record<string, any> = {}, sanitize = true, localize = true) => renderSync(extensionPath(name, template), data, sanitize, localize);
/** ST templates.js: SillyTavern's own templates (public/scripts/templates). */
export const renderTemplateAsync = (template: string, data: Record<string, any> = {}, sanitize = true, localize = true, fullPath = false) => renderAsync(fullPath ? template : templatePath('/scripts/templates', [template]), data, sanitize, localize);
export const renderTemplate = (template: string, data: Record<string, any> = {}, sanitize = true, localize = true, fullPath = false) => renderSync(fullPath ? template : templatePath('/scripts/templates', [template]), data, sanitize, localize);
