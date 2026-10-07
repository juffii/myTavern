# STscript grammar attribution

`stscript-native-metadata.ts` adapts command declarations and help from
the command declarations in `public/scripts/*.js`.
`src/web/st/theme-generator.ts` adapts `public/scripts/util/ThemeGenerator.js`.
`src/server/transcript.ts` adapts transcript extraction from `src/endpoints/search.js`.
`src/web/st/streaming-display.ts` adapts `public/scripts/streaming-display.js`.
Group activation and joined-card handling in `src/web/st/groups.ts` adapt
`public/scripts/group-chats.js` from the same source.
`stscript-parser.ts` adapts the grammar and reader methods from SillyTavern's
`public/scripts/slash-commands/SlashCommandParser.js`, from the local reference
checkout used for this project. SillyTavern is licensed under GNU AGPL v3;
the upstream license is included as `stscript-parser.LICENSE`.

Source: https://github.com/SillyTavern/SillyTavern

Changes: removed browser help, highlighting and autocomplete dependencies;
injected command definitions and parser defaults; introduced independent syntax
objects and source offsets; indexed macro names without the browser completion
helper. Runtime command execution is provided by myTavern's adapter.
