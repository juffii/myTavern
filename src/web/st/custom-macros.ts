/**
 * Macros registered at runtime (ST `registerMacro`, `macros.registry.registerMacro`), by lower-case
 * name: myTavern's macro engine reads them through `MacroEnv.custom`.
 */
import type { CustomMacro } from '@core/macros/engine';

export const customMacros = new Map<string, CustomMacro>();
